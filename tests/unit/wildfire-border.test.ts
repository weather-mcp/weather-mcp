/**
 * A search circle that leaves the area of NIFC: the empty list is no all-clear for the whole circle, and with fires
 * found the answer says what the list lacks. Distances are literals (G160).
 */
import { describe, it, expect, vi } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { foreignPlacesInCircle } from '../../src/utils/nifcBorder.js';

interface Setup {
  code?: string | Error;
  outlines?: Array<Record<string, unknown>>;
  reports?: Array<Record<string, unknown>>;
  failed?: boolean;
  cut?: boolean;
}

async function ask(args: Record<string, unknown>, setup: Setup = {}): Promise<string> {
  const { code = 'us' } = setup;
  const nifc = {
    queryFirePerimeters: vi.fn().mockResolvedValue({
      features: (setup.outlines ?? []).map((attributes) => ({ attributes })),
      ...(setup.cut ? { exceededTransferLimit: true } : {})
    }),
    queryIncidentLocations: setup.failed
      ? vi.fn().mockRejectedValue(new Error('down'))
      : vi.fn().mockResolvedValue({ features: (setup.reports ?? []).map((attributes) => ({ attributes })) })
  };
  const nominatim = {
    reverseCountry: vi.fn(async () => {
      if (code instanceof Error) throw code;
      return code;
    })
  };
  const firms = { isKeyAvailable: () => false };
  const result = await handleGetWildfireInfo(args, nifc as never, {} as never, {} as never, firms as never, nominatim as never);
  return result.content[0].text;
}

const line = (place: string): string =>
  `⚠️ This search circle reaches or nearly reaches ${place}. NIFC lists no fires there, so any would be missing from this report. ` +
  'Use `source: "firms"` for satellite fire detections in the whole circle.\n';
const SAN_DIEGO = { latitude: 32.7157, longitude: -117.1611 };
const fire = (containment: number | null, latitude = 33): Record<string, unknown> => ({
  poly_IncidentName: 'Test', attr_IncidentTypeCategory: 'WF', poly_GISAcres: 50, attr_PercentContained: containment,
  attr_InitialLatitude: latitude, attr_InitialLongitude: -117.1, attr_FireDiscoveryDateTime: Date.now() - 86_400_000
});
const report = (acres: number): Record<string, unknown> => ({
  IrwinID: '{1}', IncidentName: 'Spot', IncidentTypeCategory: 'WF', IncidentSize: acres, PercentContained: 0,
  InitialLatitude: 33, InitialLongitude: -117.1, FireDiscoveryDateTime: Date.now() - 86_400_000
});

describe('an empty list near the edge of NIFC coverage', () => {
  it.each<[string, number, number, string]>([
    ['San Diego', 32.7157, -117.1611, 'Mexico'],
    ['El Paso', 31.7619, -106.485, 'Mexico'],
    ['Laredo', 27.5064, -99.5075, 'Mexico'],
    ['Detroit', 42.3314, -83.0458, 'Canada'],
    ['Cleveland', 41.4993, -81.6944, 'Canada'],
    ['Buffalo', 42.8864, -78.8784, 'Canada'],
    ['Bellingham', 48.7519, -122.4787, 'Canada'],
    ['International Falls', 48.6023, -93.404, 'Canada'],
    ['Juneau', 58.3019, -134.4197, 'Canada'],
    ['Eastport', 44.9062, -66.99, 'Canada'],
    ['Gambell', 63.78, -171.74, 'Russia'],
    ['Miami', 25.7617, -80.1918, 'the Bahamas'],
    ['St. Thomas', 18.34, -64.93, 'the British Virgin Islands'],
    ['Guam', 13.47, 144.75, 'the Northern Mariana Islands']
  ])('%s: no ✅, and the place across the border is named', async (_name, latitude, longitude, place) => {
    const text = await ask({ latitude, longitude });
    expect(text).toContain(
      '**No wildfire is in NIFC\'s list for the part of this circle that NIFC covers (radius 100 km).**\n\n' +
      `${line(place)}\nThis is not an all-clear.\n`
    );
    expect(text).not.toContain('✅');
    expect(text).not.toContain('currently clear');
    expect(await ask({ latitude, longitude, source: 'nifc' })).toBe(text);
  });

  it.each<[string, number, number, number]>([
    ['Sacramento', 38.5816, -121.4944, 100],
    ['Los Angeles', 34.0522, -118.2437, 100],
    ['San Diego, 10 km', 32.7157, -117.1611, 10],
    ['Chicago', 41.8781, -87.6298, 200],
    ['San Juan', 18.4655, -66.1057, 100],
    ['Honolulu', 21.3069, -157.8583, 500],
    ['Fairbanks', 64.84, -147.72, 100],
    ['Key West', 24.5551, -81.78, 50]
  ])('%s: a circle inside keeps its ✅', async (_name, latitude, longitude, radius) => {
    const text = await ask({ latitude, longitude, radius });
    expect(text).toContain(`✅ **No active wildfires found within ${radius} km**`);
    expect(text).not.toContain('This search circle reaches');
  });

  it('names two places', async () => {
    expect(await ask({ latitude: 18.2, longitude: -66.3, radius: 250 }))
      .toContain(line('the Dominican Republic and the British Virgin Islands'));
  });

  it('leaves the words on an unconfirmed and on an outside point as they are', async () => {
    for (const args of [{ ...SAN_DIEGO }, { ...SAN_DIEGO, source: 'nifc' }]) {
      const text = await ask(args, { code: new Error('down') });
      expect(text).toContain('could not be confirmed as inside NIFC coverage');
      expect(text).not.toContain('This search circle reaches');
    }
    const outside = await ask({ latitude: 32.5, longitude: -117, source: 'nifc' }, { code: 'mx' });
    expect(outside).toContain('appears to be outside that coverage');
    expect(outside).not.toContain('This search circle reaches');
  });
});

describe('the line beside other answers', () => {
  it.each<[string, Setup]>([
    ['a mapped fire', { outlines: [fire(10)] }],
    ['a named report', { reports: [report(50)] }],
    ['a small report', { reports: [report(1)] }],
    ['a failed incident list', { failed: true }],
    ['a cut list', { cut: true }]
  ])('stands once beside %s', async (_name, setup) => {
    const text = await ask(SAN_DIEGO, setup);
    expect(text.split(line('Mexico'))).toHaveLength(2);
    expect(text).not.toContain('✅');
  });

  it('all contained speaks only for the fires of the list', async () => {
    const text = await ask(SAN_DIEGO, { outlines: [fire(100)] });
    expect(text).toContain('All wildfires included in this assessment are 100% contained.');
    expect(text).not.toContain('All fires within radius');
  });

  it('is absent for a circle inside', async () => {
    const text = await ask({ latitude: 38.5816, longitude: -121.4944 }, { outlines: [{ ...fire(100, 38.6), attr_InitialLongitude: -121.5 }] });
    expect(text).toContain('All fires within radius are 100% contained.');
    expect(text).not.toContain('This search circle reaches');
  });
});

describe('foreignPlacesInCircle', () => {
  it('the limit is the radius and 10 km', () => {
    // 1 degree of latitude south of the border on the 49th parallel: 111.19 km.
    expect(foreignPlacesInCircle(48, -110, 101.1)).toEqual([]);
    expect(foreignPlacesInCircle(48, -110, 101.3)).toEqual(['Canada']);
  });
  it('works across 180 degrees', () => {
    expect(foreignPlacesInCircle(52.9, 172.9, 500)).toEqual(['Russia']);
    expect(foreignPlacesInCircle(60.4, -172.7, 500)).toEqual(['Russia']);
  });
});
