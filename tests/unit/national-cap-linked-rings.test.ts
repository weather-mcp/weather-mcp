/**
 * A linked polygon document with one readable ring and one unreadable ring (T4 of
 * .devdocs/plan-untested-paths-impl.md; D4 of the design). The kept ring can still match a point,
 * but a point outside it gets no all-clear: the lost ring may have covered it.
 *
 * The other two cases of `applyRings` are held elsewhere, in `national-cap-service.test.ts`: too
 * many rings by the 257-ring test, and no usable ring by `a linked polygon document with no
 * <polygon> element sets polygonUnavailable, not an error`.
 *
 * The real `NationalCapService` runs behind a stubbed `axios` (G70). Every instant is a literal.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  return { mockGet: vi.fn() };
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({ get: mockGet, interceptors: { response: { use: () => undefined } } }))
  }
}));

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';

const NOW = new Date('2026-08-23T00:00:00Z');
const BASE = 'https://sachet.ndma.gov.in/cap_public_website/';
const DOC_URL = `${BASE}doc`;
const POLYGON_URL = `${BASE}polygon`;

/** Far from New Delhi. */
const RING = '10,70 10,71 11,71 10,70';
const SECOND_RING = '12,72 12,73 13,73 12,72';
/** Not closed, so it cannot be read. */
const OPEN_RING = '12,72 12,73 13,73 13,72';

const INDEX =
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Test</title>` +
  `<item><guid isPermaLink="false">a</guid><link>${DOC_URL}</link></item></channel></rss>`;

const DOCUMENT =
  `<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">` +
  `<cap:identifier>LR-1</cap:identifier><cap:sender>Test-SDMA</cap:sender>` +
  `<cap:sent>2026-08-23T00:00:00+00:00</cap:sent><cap:status>Actual</cap:status>` +
  `<cap:msgType>Alert</cap:msgType><cap:scope>Public</cap:scope>` +
  `<cap:info><cap:language>en</cap:language><cap:event>Flood Warning</cap:event>` +
  `<cap:urgency>Expected</cap:urgency><cap:severity>Moderate</cap:severity>` +
  `<cap:certainty>Possible</cap:certainty><cap:expires>2099-01-01T00:00:00+00:00</cap:expires>` +
  `<cap:headline>Test headline</cap:headline>` +
  `<cap:parameter><cap:valueName>Polygon URL</cap:valueName><cap:value>${POLYGON_URL}</cap:value></cap:parameter>` +
  `<cap:area><cap:areaDesc>Test District</cap:areaDesc></cap:area></cap:info></cap:alert>`;

function serve(rings: string[]): void {
  const bodies: Record<string, string> = {
    [NATIONAL_CAP_FEEDS.in.indexUrl]: INDEX,
    [DOC_URL]: DOCUMENT,
    [POLYGON_URL]: `<alert><identifier>p</identifier>${rings.map(r => `<polygon>${r}</polygon>`).join('')}</alert>`
  };
  mockGet.mockImplementation((url: string) =>
    bodies[url] === undefined
      ? Promise.reject(new Error('unexpected URL'))
      : Promise.resolve({ data: bodies[url], status: 200 })
  );
}

function service(): NationalCapService {
  return new NationalCapService({
    feeds: { in: NATIONAL_CAP_FEEDS.in },
    now: () => NOW,
    backoffJitter: () => 0.5
  });
}

/** `get_alerts` for New Delhi. */
async function newDelhi(): Promise<string> {
  const unused = {};
  const out = await handleGetAlerts(
    { latitude: 28.61, longitude: 77.21 },
    unused as NOAAService,
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    unused as GeocodingService,
    unused as MeteoAlarmService,
    unused as GeoMetService,
    { reverseCountry: vi.fn(async () => 'in') } as unknown as NominatimService,
    { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService,
    service()
  );
  return out.content[0].text;
}

describe('National CAP: a linked area set that is only partly readable', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mockGet.mockReset();
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the readable ring, marks the set incomplete and says so in the log', async () => {
    serve([RING, OPEN_RING]);

    const result = await service().getWarnings('in');

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].polygons).toHaveLength(1);
    expect(result.warnings[0].polygonUnavailable).toBe(true);
    expect(result.warnings[0].ringsDropped).toBe(1);
    expect(result.polygonUnavailableCount).toBe(1);
    expect(result.unavailableCount).toBe(0);
    const dropped = (warn.mock.calls as unknown as [string, Record<string, unknown>?][]).filter(
      call => call[1]?.reason === 'rings-dropped'
    );
    expect(dropped).toHaveLength(1);
    expect(dropped[0][1]?.securityEvent).toBe(true);
  });

  it('gives a point outside the kept ring the country-level warning and no all-clear', async () => {
    serve([RING, OPEN_RING]);

    const text = await newDelhi();

    expect(text).toContain('Test headline');
    expect(text).toContain('**Country-level warnings**');
    expect(text).not.toContain('✅');
  });

  it('gives the all-clear when both rings are read and leave the point out (control)', async () => {
    serve([RING, SECOND_RING]);

    const text = await newDelhi();

    expect(text).toContain('✅');
    expect(text).toContain('1 active warning elsewhere in India');
  });
});
