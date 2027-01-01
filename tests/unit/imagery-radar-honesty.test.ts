/** Radar answers of get_weather_imagery: partial coverage, the age of the frame, the marker beyond the map. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PNG } from 'pngjs';
import type { ImageryFrame } from '../../src/types/imagery.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const { radarFrames, whileMapIsMade } = vi.hoisted(() => ({ radarFrames: vi.fn(), whileMapIsMade: vi.fn() }));
vi.mock('../../src/services/rainviewer.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/rainviewer.js')>()),
  rainViewerService: { getPrecipitationRadar: radarFrames }
}));
vi.mock('../../src/services/basemap.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/basemap.js')>()),
  basemapService: { getBaseWindow: () => { whileMapIsMade(); return Promise.resolve(new PNG({ width: 512, height: 512 })); } }
}));
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  const tile = PNG.sync.write(new PNG({ width: 512, height: 512 }));
  return { ...actual, default: { ...actual.default, create: actual.default.create, get: () => Promise.resolve({ data: tile }) } };
});

import { formatWeatherImageryResponse, handleGetWeatherImagery } from '../../src/handlers/weatherImageryHandler.js';
import { RainViewerService } from '../../src/services/rainviewer.js';
import { TOOL_DEFINITIONS } from '../../src/server/weatherServer.js';
import { radarFrameAge } from '../../src/utils/radarFrame.js';

const NOW = new Date('2026-12-30T06:25:00Z');
let n = 0;
const frame = (minutesAgo: number, extra: Partial<ImageryFrame> = {}): ImageryFrame => ({
  url: `https://tilecache.rainviewer.com/v2/radar/honest-${++n}/512/6/26/32/4/1_1.png`,
  timestamp: new Date(NOW.getTime() - minutesAgo * 60_000),
  ...extra
});
const ask = async (args: Record<string, unknown>, frames: ImageryFrame[]): Promise<string> => {
  radarFrames.mockResolvedValue(frames);
  const { content } = await handleGetWeatherImagery(
    { latitude: 0, longitude: -30, type: 'radar', ...args }, {} as LocationStore, {} as GeocodingService);
  return content.map(c => (c.type === 'text' ? c.text : '[image]')).join('\n');
};

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { vi.useRealTimers(); });

const BLANK = 'Blank means no precipitation or no radar there; it does not show that a place is dry.';

describe('coverage', () => {
  it.each([{}, { animated: true }, { composite: true }, { type: 'precipitation', detail: 'full' }])(
    'open ocean, %o: partial coverage, and blank is not dry', async (args) => {
      const text = await ask(args, [frame(15), frame(5)].slice(args.animated ? 0 : 1));
      expect(text).toContain('**Coverage:** Partial: only where RainViewer receives a weather radar');
      expect(text).toContain(BLANK);
      expect(text).toContain('"Open ocean and high-latitude polar regions usually lack ground radar entirely and are not covered."');
      expect(text).not.toMatch(/global (precip|cover)|blank where dry|\*\*Coverage:\*\* Global|delay/i);
    });

  it('the attachment of a map says it too', async () => {
    const text = await ask({ composite: true }, [frame(5)]);
    expect(text.slice(text.indexOf('**Composited map attached:**'))).toContain(BLANK);
    expect(text).toContain('[image]');
  });

  it('the tool description names the gaps and is no longer than before', () => {
    const tool = TOOL_DEFINITIONS.get_weather_imagery;
    expect(tool.description).toContain('blank can mean no radar');
    expect(JSON.stringify(tool)).not.toMatch(/global/i);
    expect(JSON.stringify(tool).length).toBeLessThanOrEqual(2365);
  });
});

describe('age', () => {
  it.each([[0, 'recent'], [29, 'recent'], [30, 'old'], [420, 'old'], [-5, 'recent'], [-6, 'ahead'], [NaN, 'unreadable']])(
    '%s min old is %s', (minutes, kind) => {
      expect(radarFrameAge(new Date(NOW.getTime() - minutes * 60_000), NOW).kind).toBe(kind);
    });

  it('a new frame has its age and no warning', async () => {
    const text = await ask({}, [frame(7)]);
    expect(text).toContain('## 📸 Current Imagery');
    expect(text).toContain('**Timestamp:** Dec 30, 2026, 4:18 AM GMT-2 (about 7 min old)');
    expect(text).not.toContain('⚠️ **Th');
  });

  it('every frame time is on the clock of the place, in the form that the server is set to', async () => {
    vi.stubEnv('WEATHER_TIME_FORMAT', '24h');
    vi.resetModules();
    try {
      const { formatWeatherImageryResponse } = await import('../../src/handlers/weatherImageryHandler.js');
      const frames = new RainViewerService().convertFrames([{ time: NOW.getTime() / 1000 - 300, path: '/v2/radar/a' }, { time: NOW.getTime() / 1000 - 900, path: '/v2/radar/b' }], 40.71, -74.01);
      const text = formatWeatherImageryResponse({
        type: 'radar', location: { latitude: 40.71, longitude: -74.01 }, coverage: 'Partial', source: 'RainViewer', animated: true, frames, generatedAt: NOW
      }, 'full');
      expect(text).toContain('**Newest frame:** Dec 30, 2026, 01:20 EST (about 5 min old)');
      expect(text).toContain('### Frame 2 - Dec 30, 2026, 01:10 EST\n![Precipitation radar at Dec 30, 2026, 01:10 EST](');
      expect(text.match(/\d{4}-\d{2}-\d{2}T/g)).toHaveLength(1); // `Generated` alone
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it.each([['2026a', '1:50 AM GMT+1'], ['2026e', null]])('zone data %s: each frame has the offset of its own time', async (tz, before) => {
    const zoneData = Object.getOwnPropertyDescriptor(process.versions, 'tz') as PropertyDescriptor;
    const now = new Date('2026-09-20T01:02:00Z'); // Morocco went to UTC at 01:00Z
    vi.setSystemTime(now);
    Object.defineProperty(process.versions, 'tz', { ...zoneData, value: tz });
    try {
      const at = (time: string): ImageryFrame => ({ url: 'https://x.test/a.png', timestamp: new Date(time), description: `Radar at ${new Date(time).toISOString()}` });
      const frames = [at('2026-09-20T00:50:00Z'), at('2026-09-20T01:00:00Z')];
      const text = formatWeatherImageryResponse({
        type: 'radar', location: { latitude: 33.57, longitude: -7.59 }, coverage: 'Partial', source: 'RainViewer', animated: true,
        frames, newestFrame: frames[1], generatedAt: now
      }, 'full');
      if (before !== null) {
        expect(text).toContain('**Newest frame:** Sep 20, 2026, 1:00 AM GMT (about 2 min old)');
        expect(text).toContain(`### Frame 1 - Sep 20, 2026, ${before}\n![Radar at Sep 20, 2026, ${before}](`);
        expect(text).toContain('### Frame 2 - Sep 20, 2026, 1:00 AM GMT\n');
      } else {
        // This Node's own data decides then, for both frames.
        const own = (time: string): string => new Date(time).toLocaleTimeString('en-US', { timeZone: 'Africa/Casablanca', hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ');
        expect(text).toContain(`### Frame 1 - Sep 20, 2026, ${own('2026-09-20T00:50:00Z')}`);
      }
    } finally {
      Object.defineProperty(process.versions, 'tz', zoneData);
    }
  });

  it('a frame 7 hours old is called old, in the text and beside the map, and nothing says current', async () => {
    const text = await ask({ composite: true }, [frame(425)]);
    expect(text).toContain('(about 7 h 5 min old)');
    expect(text.split('This radar picture is old and does not show the present state.')).toHaveLength(3);
    expect(text).not.toMatch(/current/i);
  });

  it('a frame ahead of the clock, and an unreadable one, have no known age', async () => {
    const ahead = await ask({}, [frame(-60)]);
    expect(ahead).toContain("(ahead of this server's clock, so the age of this picture is not known)");
    expect(ahead).toContain('do not read it as the present state');
    expect(ahead).not.toContain('Current Imagery');
    expect(await ask({}, [frame(NaN)])).toContain('not readable, so the age of this picture is not known');
  });

  it('animated: the newest observed frame decides, never a forecast frame of a stale list', async () => {
    const service = new RainViewerService();
    const at = NOW.getTime() / 1000 - 7 * 3600;
    const past = service.convertFrames([{ time: at, path: '/v2/radar/stale' }], 0, -30);
    const nowcast = service.convertNowcastFrames([{ time: at + 1800, path: '/v2/radar/nowcast_x' }], at, 0, -30);
    const text = await ask({ animated: true, composite: true }, [...past, ...nowcast]);
    expect(text).toContain('**Newest frame:** Dec 29, 2026, 9:25 PM GMT-2 (about 7 h 0 min old)');
    expect(text).toContain('radar frame Dec 29, 2026, 9:25 PM GMT-2');
    expect(text).toContain('This radar picture is old');
  });
});

/** The main text of an answer and the note of its map, apart. */
const blocks = (text: string): { main: string; map: string } => {
  const at = text.indexOf('**Composited map attached:**');
  return at < 0 ? { main: text, map: '' } : { main: text.slice(0, at), map: text.slice(at) };
};
const OLD = 'This radar picture is old and does not show the present state.';

describe('each block says it for itself', () => {
  it.each([{}, { animated: true }])('an old picture, %o, with and without the map', async (args) => {
    const frames = args.animated ? [frame(425), frame(415)] : [frame(415)];
    for (const composite of [false, true]) {
      const { main, map } = blocks(await ask({ ...args, composite }, frames));
      for (const block of composite ? [main, map] : [main]) {
        expect(block).toContain('(about 6 h 55 min old)');
        expect(block).toContain(OLD);
        expect(block).toContain(BLANK);
      }
    }
  });
});

describe('one choice of the newest frame, for the text and the map', () => {
  /** The service with a list as RainViewer sends it: `[minutes ago, path]`. */
  const viaService = async (args: Record<string, unknown>, past: [number, string][], nowcast: [number, string][] = []): Promise<string> => {
    const service = new RainViewerService();
    const list = (rows: [number, string][]): object[] => rows.map(([ago, id]) => ({ time: NOW.getTime() / 1000 - ago * 60, path: `/v2/radar/${id}` }));
    (service as unknown as { client: { get: unknown } }).client.get =
      () => Promise.resolve({ data: { radar: { past: list(past), nowcast: list(nowcast) } } });
    return ask(args, await service.getPrecipitationRadar(0, -30, args.animated === true));
  };

  it.each([
    ['a frame 4 min ahead is new', [[60, 'b1'], [-4, 'b2']], [], 'Dec 30, 2026, 4:29 AM GMT-2 (about 0 min old)'],
    ['a list out of order', [[5, 'b3'], [60, 'b4']], [[1, 'b5']], 'Dec 30, 2026, 4:20 AM GMT-2 (about 5 min old)'],
    ['a frame far ahead beside a good one', [[5, 'b6'], [-60, 'b7']], [], 'Dec 30, 2026, 4:20 AM GMT-2 (about 5 min old)']
  ] as [string, [number, string][], [number, string][], string][])('%s', async (_name, past, nowcast, time) => {
    const moving = blocks(await viaService({ animated: true, composite: true }, past, nowcast));
    expect(moving.main).toContain(`**Newest frame:** ${time}`);
    expect(moving.map).toContain(`radar frame ${time}`);
    const still = blocks(await viaService({ composite: true }, past, nowcast));
    expect(still.main).toContain(`**Timestamp:** ${time}`);
    expect(still.map).toContain(`radar frame ${time}`);
    for (const block of [moving.main, moving.map, still.main, still.map]) expect(block).not.toContain('⚠️ **Th');
  });
});

it('the lead of a forecast frame counts from the newest observed frame, not from the last in the list', async () => {
  const service = new RainViewerService();
  const at = (ago: number): object => ({ time: NOW.getTime() / 1000 - ago * 60, path: `/v2/radar/lead${ago}` });
  (service as unknown as { client: { get: unknown } }).client.get =
    () => Promise.resolve({ data: { radar: { past: [at(5), at(60)], nowcast: [at(-5)] } } });
  const frames = await service.getPrecipitationRadar(0, -30, true);
  expect(frames.map(frame => frame.description)).toEqual([
    'Precipitation radar at 2026-12-30T06:20:00.000Z', 'Precipitation radar at 2026-12-30T05:25:00.000Z',
    '+10 min forecast (precipitation radar at 2026-12-30T06:30:00.000Z)'
  ]);
});

it('the age is read after the map is made: a frame that turns old meanwhile is called old', async () => {
  for (const args of [{}, { animated: true }]) {
    vi.setSystemTime(NOW);
    whileMapIsMade.mockImplementationOnce(() => vi.setSystemTime(NOW.getTime() + 2000));
    const { main, map } = blocks(await ask({ ...args, composite: true }, [frame(40), frame(30 - 1 / 60)].slice(args.animated ? 0 : 1)));
    for (const block of [main, map]) {
      expect(block).toContain('(about 30 min old)');
      expect(block).toContain(OLD);
    }
    expect(main).not.toContain('Current Imagery');
    expect(main).toContain('*Generated: 2026-12-30T06:25:02.000Z*');
  }
});

describe('beyond the map', () => {
  it.each([[89, false], [-89, false], [85, true]])('latitude %s: at the requested location is %s', async (latitude, onMap) => {
    const text = await ask({ latitude, composite: true }, [frame(5)]);
    expect(text.includes('a marker at the requested location')).toBe(onMap);
    expect(text.includes('the requested location is not on it')).toBe(!onMap);
  });
});

it('a satellite answer has no radar text', () => {
  const text = formatWeatherImageryResponse({
    type: 'satellite', location: { latitude: 0, longitude: -30 }, coverage: 'x', source: 'x', animated: false,
    frames: [frame(500, { url: 'https://example.com/satellite.png' })], generatedAt: NOW
  });
  expect(text).toContain('## 📸 Current Imagery');
  expect(text).not.toMatch(/radar/i);
});
