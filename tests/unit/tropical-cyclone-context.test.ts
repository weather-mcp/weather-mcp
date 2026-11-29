import { describe, it, expect, beforeEach, afterEach, vi, type Mock, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveTropicalCycloneLines } from '../../src/handlers/tropicalCycloneContext.js';
import type { NhcService } from '../../src/services/nhc.js';
import type { NhcStorm } from '../../src/types/nhc.js';
import { readFirstKmlEntry } from '../../src/utils/kmz.js';
import {
  parseConeKml,
  parseCurrentStorms,
  type ParsedCurrentStorms
} from '../../src/utils/tropicalCyclones.js';
import type { Ring } from '../../src/utils/pointInPolygon.js';
import { logger } from '../../src/utils/logger.js';

// Frozen clock anchored just after the 2024-09-27 capture's newest `lastUpdate`
// (2024-09-27T12:00:00.000Z; Isaac's is 09:00Z), per G67.
const NOW = Date.parse('2024-09-27T12:05:00.000Z');

function fixture(name: string): Buffer {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)));
}

function feed(name = 'nhc-current-storms-20240927.json'): ParsedCurrentStorms {
  return parseCurrentStorms(JSON.parse(fixture(name).toString('utf8')));
}

const CONE_FILES: Record<string, string> = {
  'https://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_CONE.kmz': 'nhc-cone-al092024-016Aadv.kmz',
  'https://www.nhc.noaa.gov/storm_graphics/api/AL102024_006adv_CONE.kmz': 'nhc-cone-al102024-006adv.kmz',
  'https://www.nhc.noaa.gov/storm_graphics/api/EP102024_018Aadv_CONE.kmz': 'nhc-cone-ep102024-018Aadv.kmz'
};
const HELENE_CONE = 'https://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_CONE.kmz';
const ISAAC_CONE = 'https://www.nhc.noaa.gov/storm_graphics/api/AL102024_006adv_CONE.kmz';

function realCone(url: string): Ring[] {
  const file = CONE_FILES[url];
  if (file === undefined) throw new Error('unexpected cone URL in test');
  return parseConeKml(readFirstKmlEntry(new Uint8Array(fixture(file))));
}

interface StubService {
  service: NhcService;
  getActiveStorms: Mock<() => Promise<ParsedCurrentStorms>>;
  getCone: Mock<(url: string) => Promise<Ring[]>>;
}

/** A stub `NhcService`: the real 2024 capture and the real cone files unless overridden. */
function stub(storms: ParsedCurrentStorms = feed()): StubService {
  const getActiveStorms = vi.fn(() => Promise.resolve(storms));
  const getCone = vi.fn((url: string) => Promise.resolve(realCone(url)));
  return {
    service: { getActiveStorms, getCone } as unknown as NhcService,
    getActiveStorms,
    getCone
  };
}

// Points measured against the real capture and cones (calculateDistance / pointInCone):
// Knoxville TN: Helene 213 km, inside Helene's cone.
const KNOXVILLE = { lat: 35.96, lon: -83.92 };
// Tampa FL: Helene 697 km, inside no cone.
const TAMPA = { lat: 27.95, lon: -82.46 };
// Mid-Atlantic: Isaac 1,783 km (beyond the radius), inside Isaac's cone.
const MID_ATLANTIC = { lat: 45, lon: -30 };
// London: every storm over 4,000 km away, inside no cone.
const LONDON = { lat: 51.5, lon: -0.12 };

function run(
  s: StubService,
  point: { lat: number; lon: number },
  nowMs = NOW
): Promise<string> {
  return resolveTropicalCycloneLines(s.service, point.lat, point.lon, 'America/New_York', '12h', nowMs);
}

interface ParsedBlockLine {
  head: string;
  cone: boolean;
}

/**
 * Parse the whole block into its 🌀 lines; throws unless the block is
 * exactly a sequence of whole lines (G96: assert on each line, not the block).
 */
function parseBlock(block: string): ParsedBlockLine[] {
  if (block === '') return [];
  if (!block.endsWith('\n')) throw new Error(`block does not end in a newline: ${JSON.stringify(block)}`);
  return block
    .slice(0, -1)
    .split('\n')
    .map((line) => {
      const m =
        /^🌀 \*\*Tropical cyclone:\*\* ([^—]+?) — [^\n]*?\.( This point is inside its 5-day forecast cone\.)?( NHC advisory [^\n]*\.)?$/.exec(
          line
        );
      if (m === null) throw new Error(`line did not parse: ${JSON.stringify(line)}`);
      return { head: m[1], cone: m[2] !== undefined };
    });
}

describe('resolveTropicalCycloneLines', () => {
  let warnSpy: MockInstance<typeof logger.warn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function warnMessages(): string[] {
    return warnSpy.mock.calls.map((call) => call[0]);
  }

  describe('the feed', () => {
    it('renders nothing and warns nothing for the real empty feed', async () => {
      const s = stub(feed('nhc-current-storms-empty.json'));
      await expect(run(s, KNOXVILLE)).resolves.toBe('');
      expect(warnSpy).not.toHaveBeenCalled();
      expect(s.getCone).not.toHaveBeenCalled();
    });

    it('renders nothing and warns once when the feed rejects', async () => {
      const s = stub();
      s.getActiveStorms.mockImplementation(() => Promise.reject(new Error('NHC storm feed is not available')));
      await expect(run(s, KNOXVILLE)).resolves.toBe('');
      expect(warnMessages()).toEqual(['NHC storm feed lookup failed; omitting tropical cyclone context']);
      expect(warnSpy.mock.calls[0][1]).toEqual({ service: 'NHC', errorType: 'Error', securityEvent: true });
      expect(s.getCone).not.toHaveBeenCalled();
    });

    it('renders nothing when the service throws synchronously', async () => {
      const s = stub();
      s.getActiveStorms.mockImplementation(() => {
        throw new TypeError('boom');
      });
      await expect(run(s, KNOXVILLE)).resolves.toBe('');
      expect(warnMessages()).toEqual(['NHC storm feed lookup failed; omitting tropical cyclone context']);
      expect(warnSpy.mock.calls[0][1]).toMatchObject({ errorType: 'TypeError' });
    });
  });

  describe('the 2024-09-27 replay', () => {
    it('renders Helene with the cone sentence at a point inside her cone', async () => {
      const s = stub();
      const block = await run(s, KNOXVILLE);
      expect(parseBlock(block)).toEqual([{ head: 'Tropical Storm Helene (TS)', cone: true }]);
      expect(block).toBe(
        '🌀 **Tropical cyclone:** Tropical Storm Helene (TS) — 50 kt (58 mph, 93 km/h), 972 mb — ' +
          '213 km (132 mi) SE of this point, moving N at 30 mph (48 km/h). ' +
          'This point is inside its 5-day forecast cone. NHC advisory 016A, issued Sep 27, 2024, 8:00 AM EDT.\n'
      );
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('renders a storm beyond 1,000 km whose cone contains the point', async () => {
      const block = await run(stub(), MID_ATLANTIC);
      expect(parseBlock(block)).toEqual([{ head: 'Hurricane Isaac (HU)', cone: true }]);
    });

    it('renders a storm within 1,000 km without the cone sentence when the point is outside every cone', async () => {
      const block = await run(stub(), TAMPA);
      expect(parseBlock(block)).toEqual([{ head: 'Tropical Storm Helene (TS)', cone: false }]);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('renders nothing at a point far from every storm and outside every cone', async () => {
      const s = stub();
      await expect(run(s, LONDON)).resolves.toBe('');
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('starts every fresh storm’s cone before any settles (concurrent)', async () => {
      const s = stub();
      const pending: { url: string; resolve: (rings: Ring[]) => void }[] = [];
      s.getCone.mockImplementation(
        (url: string) => new Promise<Ring[]>((resolve) => pending.push({ url, resolve }))
      );
      const result = run(s, KNOXVILLE);
      await vi.waitFor(() => expect(pending).toHaveLength(3));
      expect(pending.map((p) => p.url).sort()).toEqual(Object.keys(CONE_FILES).sort());
      for (const p of pending) p.resolve(realCone(p.url));
      expect(parseBlock(await result)).toEqual([{ head: 'Tropical Storm Helene (TS)', cone: true }]);
    });
  });

  describe('a failed cone drops only its sentence', () => {
    it('renders the line without the cone sentence and warns once when the cone rejects', async () => {
      const s = stub();
      s.getCone.mockImplementation((url: string) =>
        url === HELENE_CONE
          ? Promise.reject(new Error('NHC forecast cone is not available'))
          : Promise.resolve(realCone(url))
      );
      // Knoxville is inside Helene's real cone, so a working cone would add the sentence.
      const text = await run(stub(), KNOXVILLE);
      expect(parseBlock(text)[0].cone).toBe(true);

      warnSpy.mockClear();
      const failed = await run(s, KNOXVILLE);
      expect(parseBlock(failed)).toEqual([{ head: 'Tropical Storm Helene (TS)', cone: false }]);
      expect(warnMessages()).toEqual(['NHC forecast cone lookup failed; omitting the cone sentence']);
      expect(warnSpy.mock.calls[0][1]).toEqual({ service: 'NHC', errorType: 'Error', securityEvent: true });
    });

    it('treats a synchronous throw from getCone as a cone failure', async () => {
      const s = stub();
      s.getCone.mockImplementation((url: string) => {
        if (url === HELENE_CONE) throw new RangeError('sync');
        return Promise.resolve(realCone(url));
      });
      const block = await run(s, KNOXVILLE);
      expect(parseBlock(block)).toEqual([{ head: 'Tropical Storm Helene (TS)', cone: false }]);
      expect(warnMessages()).toEqual(['NHC forecast cone lookup failed; omitting the cone sentence']);
    });

    it('renders nothing for a storm beyond 1,000 km whose cone rejects', async () => {
      const s = stub();
      s.getCone.mockImplementation((url: string) =>
        url === ISAAC_CONE ? Promise.reject(new Error('NHC forecast cone is not available')) : Promise.resolve(realCone(url))
      );
      await expect(run(s, MID_ATLANTIC)).resolves.toBe('');
      expect(warnMessages()).toEqual(['NHC forecast cone lookup failed; omitting the cone sentence']);
    });

    it('requests no cone for a storm without one, and renders it near without the sentence', async () => {
      const base = feed();
      const helene = base.storms.find((st) => st.id === 'al092024') as NhcStorm;
      const s = stub({ storms: [{ ...helene, coneUrl: undefined }], trimmed: false });
      const block = await run(s, KNOXVILLE);
      expect(parseBlock(block)).toEqual([{ head: 'Tropical Storm Helene (TS)', cone: false }]);
      expect(s.getCone).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe('order and staleness', () => {
    it('renders two qualifying storms nearest first, whatever the feed order', async () => {
      const base = feed();
      const helene = base.storms.find((st) => st.id === 'al092024') as NhcStorm;
      const isaac = base.storms.find((st) => st.id === 'al102024') as NhcStorm;
      // Isaac relocated about 450 km east of Knoxville, listed first; Helene is 213 km away.
      const nearIsaac: NhcStorm = { ...isaac, latitude: 36.0, longitude: -78.9 };
      const s = stub({ storms: [nearIsaac, helene], trimmed: false });
      const block = await run(s, KNOXVILLE);
      expect(parseBlock(block).map((l) => l.head)).toEqual([
        'Tropical Storm Helene (TS)',
        'Hurricane Isaac (HU)'
      ]);
    });

    it('skips a stale record with one warn and fetches no cone for it', async () => {
      // 2024-09-28T09:30Z: Isaac (09:00Z the day before) is 24.5 h old; Helene and John 21.5 h.
      const later = Date.parse('2024-09-28T09:30:00.000Z');
      const s = stub();
      const block = await run(s, MID_ATLANTIC, later);
      expect(block).toBe('');
      expect(warnMessages()).toEqual(['NHC storm record stale; omitting it']);
      expect(warnSpy.mock.calls[0][1]).toEqual({ service: 'NHC', errorType: 'StaleRecord', securityEvent: true });
      expect(s.getCone.mock.calls.map((c) => c[0])).not.toContain(ISAAC_CONE);
      expect(s.getCone).toHaveBeenCalledTimes(2);

      // The fresh storm still renders at the same clock.
      warnSpy.mockClear();
      expect(parseBlock(await run(stub(), KNOXVILLE, later))).toEqual([
        { head: 'Tropical Storm Helene (TS)', cone: true }
      ]);
    });
  });

  describe('privacy of the warns', () => {
    it('carries no coordinate and no storm id in any logger argument', async () => {
      const failing = stub();
      failing.getCone.mockImplementation(() => Promise.reject(new Error('NHC forecast cone is not available')));
      await run(failing, KNOXVILLE, Date.parse('2024-09-28T09:30:00.000Z'));
      const feedDown = stub();
      feedDown.getActiveStorms.mockImplementation(() => Promise.reject(new Error('Unable to connect to the NHC')));
      await run(feedDown, KNOXVILLE);

      // Stale (Isaac), two cone failures (Helene, John), one feed failure.
      expect(warnSpy).toHaveBeenCalledTimes(4);
      const logged = JSON.stringify(warnSpy.mock.calls);
      const forbidden = [
        String(KNOXVILLE.lat),
        String(KNOXVILLE.lon),
        KNOXVILLE.lat.toFixed(1),
        KNOXVILLE.lon.toFixed(1),
        '3596',
        '8392',
        ...feed().storms.flatMap((st) => [st.id, st.id.toUpperCase(), st.name ?? '', String(st.latitude), String(st.longitude)])
      ].filter((token) => token !== '');
      for (const token of forbidden) {
        expect(logged).not.toContain(token);
      }
    });
  });
});
