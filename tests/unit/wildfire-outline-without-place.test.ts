/**
 * A US fire whose outline row has no usable place, while the incident list has its reported point. The point was left
 * out as "already mapped", so a fire 4 km away gave no danger level. All rows are made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';

const HERE = { latitude: 38.5816, longitude: -121.4944 };
const NOW = Date.parse('2026-12-17T12:00:00Z');
const ID = '{AAAA0000-0000-0000-0000-000000000001}';
const north = (km: number): number => HERE.latitude + (km / 6371) * (180 / Math.PI);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

const outline = (containment: number | null, extra: object = {}): object => ({
  attributes: {
    poly_IncidentName: 'Ridge', attr_IncidentTypeCategory: 'WF', poly_GISAcres: 900, attr_PercentContained: containment,
    attr_FireDiscoveryDateTime: NOW - 14 * 86_400_000, attr_IrwinID: ID, ...extra
  }
});
const report = (km: number, containment: number | null, id = ID.slice(1, -1).toLowerCase(), place?: object): object => ({
  attributes: {
    IrwinID: id, IncidentName: 'Ridge', IncidentTypeCategory: 'WF', IncidentSize: 900, PercentContained: containment,
    FireDiscoveryDateTime: NOW - 14 * 86_400_000
  },
  geometry: place ?? { x: HERE.longitude, y: north(km) }
});

async function ask(outlines: object[], incidents: object[]): Promise<string> {
  const nifc = { queryFirePerimeters: async () => ({ features: outlines }), queryIncidentLocations: async () => ({ features: incidents }) };
  const result = await handleGetWildfireInfo(HERE, nifc as never, {} as never, {} as never, undefined, { reverseCountry: async () => 'us' } as never);
  expect(result.isError).toBeUndefined();
  return result.content[0].text;
}

const UNKNOWN_PLACE = 'Its distance is unknown';

describe('an outline with no usable place', () => {
  it('takes the reported point of the same fire, as one entry, and sets the level', async () => {
    const text = await ask([outline(5)], [report(4.1, 5)]);
    expect(text).toContain('**Found 1 active fire**');
    expect(text).toContain('**Distance:** 4.1 km');
    expect(text).toContain('**Measured to:** reported point of origin (NIFC published no usable perimeter)');
    expect(text).toContain('**EXTREME DANGER** - Wildfire within 5 km');
    expect(text).not.toContain('reported without a mapped outline');
    expect(text).not.toContain(UNKNOWN_PLACE);
  });

  it('takes the nearest of two points, in either order', async () => {
    for (const rows of [[report(4.1, 5), report(30, 5)], [report(30, 5), report(4.1, 5)]]) {
      expect(await ask([outline(5)], rows)).toContain('**Distance:** 4.1 km');
    }
  });

  it('reads the longitude of the point, not only its latitude', async () => {
    const east = report(0, 5, undefined, { x: -121.3944, y: HERE.latitude });
    const text = await ask([outline(5)], [east]);
    expect(text).toContain('**Distance:** 8.7 km (5.41 mi)');
    expect(text).toContain('**HIGH ALERT**');
    for (const rows of [[east, report(4.1, 5)], [report(4.1, 5), east]]) {
      expect(await ask([outline(5)], rows)).toContain('**Distance:** 4.1 km');
    }
  });

  it.each([[75, 12, 40, 12], [75, 40, 12, 12], [20, 40, 60, 20], [75, 0, 40, 0]])(
    'shows the lowest containment: outline %s, nearest %s, farther %s', async (own, nearest, farther, shown) => {
      for (const rows of [[report(4.1, nearest), report(30, farther)], [report(30, farther), report(4.1, nearest)]]) {
        const text = await ask([outline(own)], rows);
        expect(text).toContain('**Distance:** 4.1 km');
        expect(text).toContain(`**Containment:** ${shown}% `);
      }
    });

  it.each([[99], [99.49]])('takes the place when the lowest containment shows as 99%% (%s), in either order', async value => {
    for (const [own, listed] of [[100, value], [value, 100]]) {
      const text = await ask([outline(own)], [report(4.1, listed)]);
      expect(text).toContain('**Distance:** 4.1 km');
      expect(text).toContain('**Containment:** 99% ');
      expect(text).toContain('**EXTREME DANGER** - Wildfire within 5 km');
      expect(text).not.toContain(UNKNOWN_PLACE);
    }
  });

  it.each([[99.5], [99.99], [100]])('stays without a place when the lowest containment shows as 100%% (%s), in either order', async value => {
    for (const [own, listed] of [[100, value], [value, 100]]) {
      const text = await ask([outline(own)], [report(4.1, listed)]);
      expect(text).toContain('**Distance:** not reported');
      expect(text).toContain('**Containment:** 100% ');
      expect(text).toContain(UNKNOWN_PLACE);
      expect(text).toContain('Do not read this section as an all-clear');
      expect(text).not.toContain('EXTREME DANGER');
    }
  });

  it('stays in the answer without a place when the point is beyond the radius or of another fire', async () => {
    const other = 'bbbb0000-0000-0000-0000-000000000001';
    for (const row of [report(140, 5), report(4.1, 5, other)]) {
      const text = await ask([outline(5)], [row]);
      expect(text).toContain('**Distance:** not reported');
      expect(text).toContain(UNKNOWN_PLACE);
    }
  });

  it('is not called contained when the incident list says that it is not', async () => {
    const text = await ask([outline(100)], [report(4.1, 5)]);
    expect(text).toContain('**EXTREME DANGER** - Wildfire within 5 km');
    expect(text).not.toContain('100% contained');
  });

  it.each([[100], [null]])('stays without a place at 100% that the incident list does not contradict (%s)', async listed => {
    const text = await ask([outline(100)], [report(4.1, listed)]);
    expect(text).toContain('**Distance:** not reported');
    expect(text).toContain(UNKNOWN_PLACE);
    expect(text).toContain('Do not read this section as an all-clear');
  });

  it('is not called contained when only the incident list says so', async () => {
    const text = await ask([outline(null)], [report(4.1, 100)]);
    expect(text).toContain('**Containment:** not reported');
    expect(text).toContain('**EXTREME DANGER** - Wildfire within 5 km');
  });

  it('keeps its own point of origin where it has one', async () => {
    const text = await ask([outline(5, { attr_InitialLatitude: north(20), attr_InitialLongitude: HERE.longitude })], [report(4.1, 5)]);
    expect(text).toContain('**Distance:** 20.0 km');
  });
});
