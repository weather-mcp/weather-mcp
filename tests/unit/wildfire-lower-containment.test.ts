/**
 * One fire in both NIFC lists with two containment figures: the lower one is shown and decides
 * (safety review of 2026-12-30, S4).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { logger } from '../../src/utils/logger.js';

const BASE = { latitude: 38.5816, longitude: -121.4944 };
const north = (km: number): number => BASE.latitude + (km / 6371) * (180 / Math.PI);
const RECENT = Date.now() - 6 * 86_400_000;

interface Outline { name: string; km: number | null; contained: number | null; id?: string; type?: string }
const outline = ({ name, km, contained, id, type = 'WF' }: Outline): unknown => ({
  attributes: {
    poly_IncidentName: name, attr_IncidentTypeCategory: type, poly_GISAcres: 5200, attr_PercentContained: contained,
    attr_FireDiscoveryDateTime: RECENT, attr_IrwinID: id
  },
  ...(km === null ? {} : { geometry: { rings: [[[BASE.longitude, north(km)]]] } })
});
const incident = (id: string, contained: unknown, km: number | null = 4.2, type = 'WF'): unknown => ({
  attributes: { IrwinID: `{${id.toUpperCase()}}`, IncidentName: 'Row', IncidentTypeCategory: type, IncidentSize: 7400, PercentContained: contained, FireDiscoveryDateTime: RECENT },
  ...(km === null ? {} : { geometry: { x: BASE.longitude, y: north(km) } })
});

async function render(outlines: unknown[], incidents: unknown[], detail = 'standard'): Promise<string> {
  const result = await handleGetWildfireInfo(
    { ...BASE, detail },
    { queryFirePerimeters: async () => ({ features: outlines }), queryIncidentLocations: async () => ({ features: incidents }) } as never,
    {} as never, {} as never, undefined, { reverseCountry: async () => 'us' } as never
  );
  expect('isError' in result).toBe(false);
  return result.content[0].text;
}
const ridge = (contained: number | null, km: number | null = 4.4): unknown => outline({ name: 'Test Ridge', km, contained, id: 'abc-1' });

beforeEach(() => {
  for (const level of ['info', 'warn', 'error', 'debug'] as const) vi.spyOn(logger, level).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('a mapped fire with a lower figure in the incident list', () => {
  it('shows the lower figure and sets the danger level', async () => {
    const text = await render([ridge(100)], [incident('abc-1', 40)]);
    expect(text).toContain('**Containment:** 40% ████░░░░░░\n');
    expect(text).toContain('⚠️ **EXTREME DANGER** - Wildfire within 5 km');
    expect(text).not.toContain('100% contained');
    expect(text).not.toContain('**Containment:** 100%');
  });

  it.each<[string, number | null, unknown[], string]>([
    ['the outline has the lower one', 30, [incident('abc-1', 90)], '30%'],
    ['two rows of the id differ', 100, [incident('abc-1', 95), incident('abc-1', 20)], '20%'],
    ['the row has 0', 100, [incident('abc-1', 0)], '0%'],
    ['the row has no figure', 100, [incident('abc-1', null)], '100%'],
    ['the figure of the row cannot be right', 100, [incident('abc-1', -5)], '100%'],
    ['the row is a planned burn', 100, [incident('abc-1', 0, 4.2, 'RX')], '100%'],
    ['the row is another fire', 100, [incident('xyz-9', 0, 300)], '100%'],
    ['the outline has no figure', null, [incident('abc-1', 40)], 'not reported']
  ])('uses the right figure when %s', async (_label, contained, rows, shown) => {
    expect(await render([ridge(contained)], rows)).toContain(`**Containment:** ${shown}`);
  });

  it('gives no all-contained text for a fire with no place inside the radius', async () => {
    for (const km of [null, 300]) {
      const text = await render([ridge(100, null)], [incident('abc-1', 40, km)]);
      expect(text).toContain('**Containment:** 40%');
      expect(text).not.toContain('100% contained');
      expect(text).toContain('⚠️ 1 wildfire in this search area has no published location (Test Ridge).');
      expect(text).toContain('Do not read this section as an all-clear.');
    }
  });

  it('keeps the all-contained text when both lists say 100%', async () => {
    expect(await render([ridge(100)], [incident('abc-1', 100)])).toContain('ℹ️ All fires within radius are 100% contained.');
  });

  it('still names the fire that would have set the level, when its entry is not listed', async () => {
    const done = [1, 2, 3, 4].map(i => outline({ name: `Done ${i}`, km: 5 + i, contained: 100 }));
    const far = outline({ name: 'Far Creek', km: 30.2, contained: 10 });
    const before = await render([ridge(100), ...done, far], []);
    expect(before).toContain('The fire that sets this level is Far Creek, 30.2 km away. Its entry is not among those listed above.\n');

    const text = await render([ridge(100), ...done, far], [incident('abc-1', 40)]);
    expect(text).toContain('EXTREME DANGER');
    expect(text).toContain('\nAnother wildfire, Far Creek, 30.2 km away, is not reported as contained either. Its entry is not among those listed above.\n');
    // Not when it is listed, and not when the outline itself says less than 100%.
    expect(await render([ridge(100), far], [incident('abc-1', 40)])).not.toContain('contained either');
    expect(await render([ridge(50), ...done, far], [incident('abc-1', 40)])).not.toContain('contained either');
  });

  it.each([['standard', 4], ['full', 24]] as const)('names one whose place came from the incident list, with the basis of its distance, at %s', async (detail, count) => {
    const done = Array.from({ length: count }, (_, i) => outline({ name: `Done ${i}`, km: 5 + i, contained: 100 }));
    const rescued = outline({ name: 'Rescued', km: null, contained: 100, id: 'res-2' });
    const near = ridge(100);
    const rows = [incident('res-2', 40, 32)];
    expect(await render([near, ...done, rescued], rows, detail)).toContain('The fire that sets this level is Rescued, 32.0 km away.');
    expect(await render([near, ...done, rescued], [...rows, incident('abc-1', 40)], detail)).toContain(
      '\nAnother wildfire, Rescued, 32.0 km away, is not reported as contained either. Its entry is not among those listed above. ' +
      'NIFC published no usable perimeter for it. Its distance is to the reported point of origin, and its edge can be nearer.\n'
    );
  });

  it('never starts a line with the name of a displaced fire, and says when its type is not known', async () => {
    const done = [1, 2, 3, 4].map(i => outline({ name: `Done ${i}`, km: 5 + i, contained: 100 }));
    const text = await render([ridge(100), ...done, outline({ name: '1. Ridge', km: 32, contained: 10, type: '?' })], [incident('abc-1', 40)]);
    expect(text).not.toMatch(/^1\. Ridge/m);
    expect(text).toContain('Another wildfire, 1. Ridge, 32.0 km away, is not reported as contained either. Its entry is not among those listed above. It has no recognized type in these results.\n');
  });

  it.each([[0.3, 26.1, 'Far East'], [0.4, 34.7, 'Far North']])('measures the distance to the east too: %d degrees', async (degrees, km, name) => {
    const done = [1, 2, 3, 4].map(i => outline({ name: `Done ${i}`, km: 5 + i, contained: 100 }));
    const east = outline({ name: 'Far East', km: 0, contained: 10 }) as { geometry: { rings: number[][][] } };
    east.geometry.rings = [[[BASE.longitude + degrees, BASE.latitude]]];
    const text = await render([ridge(100), ...done, outline({ name: 'Far North', km: 30, contained: 10 }), east], []);
    expect(text).toContain(`The fire that sets this level is ${name}, ${name === 'Far East' ? km.toFixed(1) : '30.0'} km away.`);
  });
});
