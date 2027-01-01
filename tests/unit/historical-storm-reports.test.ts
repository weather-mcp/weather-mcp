/**
 * get_historical_weather's SPC storm-report section (plan-spc-storm-reports T3), driven through the
 * real handleGetHistoricalWeather with fake NOAA / Open-Meteo services and a fake SpcService as the
 * sixth argument. The 2025-04-02 fixture is a live capture; expected rows come from the real
 * parser and selector (G36). Each construct is asserted on its own line (G96).
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { SpcService, StormReportDayResult } from '../../src/services/spc.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { parseStormReportCsv, type StormReportFile } from '../../src/utils/stormReports.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { DateTime, Settings } from 'luxon';
import { logger } from '../../src/utils/logger.js';

const NEVADA_MO = { latitude: 37.8392, longitude: -94.3547 };
const FAR_FROM_REPORTS = { latitude: 37.8392, longitude: -93.6 }; // about 40 mi east of Nevada, MO
const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const ATKA = { latitude: 52.2, longitude: -174.2 }; // Aleutians, west of -170

const FIXTURE: StormReportFile = parseStormReportCsv(
  readFileSync(fileURLToPath(new URL('../fixtures/spc-reports-250402-filtered.csv', import.meta.url)), 'utf8')
);

const CAVEAT =
  '*SPC local storm reports within 25 miles, United States only. Each SPC report day runs 12:00 UTC on its date to 12:00 UTC the next day. Preliminary reports, not exhaustive; absence does not mean no severe weather occurred.*';

function archiveResponse(): OpenMeteoHistoricalResponse {
  return {
    latitude: 37.84,
    longitude: -94.35,
    generationtime_ms: 0.1,
    utc_offset_seconds: -18000,
    timezone: 'America/Chicago',
    timezone_abbreviation: 'CDT',
    elevation: 270,
    hourly: { time: ['2025-04-02T00:00'], temperature_2m: [20] },
  } as OpenMeteoHistoricalResponse;
}

function fakes(noaaError?: Error) {
  return {
    noaa: {
      getHistoricalObservations: noaaError ? vi.fn().mockRejectedValue(noaaError) : vi.fn().mockResolvedValue({ features: [] }),
    },
    openMeteo: {
      getHistoricalWeather: vi.fn().mockResolvedValue(archiveResponse()),
      getWeatherDescription: vi.fn(() => 'WX'),
    },
  };
}

function spcWith(answer: (day: string) => Promise<StormReportDayResult>) {
  return { getStormReports: vi.fn(answer) };
}

async function call(
  args: Record<string, unknown>,
  spc: ReturnType<typeof spcWith> | undefined,
  f = fakes()
): Promise<string> {
  const result = await handleGetHistoricalWeather(
    args,
    f.noaa as unknown as NOAAService,
    f.openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    spc as unknown as SpcService | undefined
  );
  return result.content.map((b) => b.text).join('\n');
}

const published = (file: StormReportFile) => () => Promise.resolve({ status: 'published', file } as StormReportDayResult);

function recentDate(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 86400000).toISOString().split('T')[0];
}

describe('get_historical_weather SPC storm-report section', () => {
  let warnSpy: MockInstance<typeof logger.warn>;
  beforeEach(() => {
    // In summer time, as the dates asked for.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T18:00:00Z') });
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ['a non-US point', { ...LONDON, start_date: '2025-04-02', end_date: '2025-04-02' }],
    ['an 8-day range', { ...NEVADA_MO, start_date: '2025-04-01', end_date: '2025-04-08' }],
    ['a 2010 date', { ...NEVADA_MO, start_date: '2010-06-01', end_date: '2010-06-01' }],
  ])('%s makes no storm-report request and renders as without the service', async (_name, args) => {
    const spc = spcWith(published(FIXTURE));
    const withService = await call(args, spc);
    const without = await call(args, undefined);
    expect(spc.getStormReports).not.toHaveBeenCalled();
    expect(withService).toBe(without);
  });

  it('a saved location inside the US box whose country is CA makes no request', async () => {
    const store = {
      get: (alias: string) =>
        alias === 'windsor' ? { name: 'Windsor', latitude: 42.31, longitude: -83.04, country_code: 'CA' } : undefined,
      getAll: () => ({ windsor: { name: 'Windsor', latitude: 42.31, longitude: -83.04, country_code: 'CA' } }),
    };
    const spc = spcWith(published(FIXTURE));
    const f = fakes();
    await handleGetHistoricalWeather(
      { location_name: 'windsor', start_date: '2025-04-02', end_date: '2025-04-02' },
      f.noaa as unknown as NOAAService,
      f.openMeteo as unknown as OpenMeteoService,
      store as unknown as LocationStore,
      {} as unknown as GeocodingService,
      spc as unknown as SpcService
    );
    expect(spc.getStormReports).not.toHaveBeenCalled();
  });

  it('lists the Nevada, MO reports of 2025-04-02 nearest first, with the heading and caveat', async () => {
    const spc = spcWith((day) => published(day === '2025-04-02' ? FIXTURE : { ...FIXTURE, reports: [] })());
    const text = await call({ ...NEVADA_MO, start_date: '2025-04-02', end_date: '2025-04-02' }, spc);
    expect(spc.getStormReports.mock.calls).toEqual([['2025-04-01'], ['2025-04-02']]);
    expect(text).toContain('\n## Storm Reports (NOAA SPC, preliminary)\n');
    expect(text).toContain(CAVEAT);
    expect(text).toContain('\n### 2025-04-02\n');
    const section = text.slice(text.indexOf('## Storm Reports'));
    const rows = section.split('\n').filter((l) => l.startsWith('- **'));
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatch(/^- \*\*Tornado\*\* \(no rating in the rating field\) — 12:40 UTC \(7:40 AM CDT\), Nevada, Vernon County, MO · 0\.3 mi E — /);
    expect(rows[1]).toMatch(/^- \*\*Damaging wind\*\* \(speed not measured\) — 12:24 UTC \(7:24 AM CDT\), 4 WSW Moundville, Vernon County, MO · 10\.9 mi SW/);
    expect(rows[3]).toMatch(/Arcadia, Crawford County, KS · 20\.0 mi SW/);
    for (const row of rows) expect(row).not.toMatch(/[\u202f\u00a0]/);
  });

  it.each([
    ['UNK', 'no rating in the rating field'],
    ['', 'no rating in the rating field'],
    ['EF2', 'EF2'],
    ['2', 'EF2'],
  ])('a tornado of magnitude "%s" prints (%s)', async (magnitude, shown) => {
    const file: StormReportFile = {
      trimmed: false,
      skippedRows: 0,
      reports: [
        { kind: 'tornado', hhmm: '1800', magnitude, location: 'Here', county: 'Vernon', state: 'MO', lat: 37.84, lon: -94.35, comments: '' },
      ],
    };
    const text = await call({ ...NEVADA_MO, start_date: '2025-04-02', end_date: '2025-04-02' }, spcWith(published(file)));
    const rows = text.split('\n').filter((l) => l.startsWith('- **Tornado**'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/^- \*\*Tornado\*\* \([^()]+\) — 18:00 UTC \(1:00 PM CDT\), Here, Vernon County, MO · [\d.]+ mi [NSEW]+$/);
    expect(rows[0].startsWith(`- **Tornado** (${shown}) — `)).toBe(true);
  });

  it('metric states the rounded radius and renders km', async () => {
    const spc = spcWith(published(FIXTURE));
    const text = await call({ ...NEVADA_MO, start_date: '2025-04-02', end_date: '2025-04-02', units: 'metric' }, spc);
    expect(text).toContain('within 40.2 km, United States only');
    expect(text.split('\n').find((l) => l.startsWith('- **Tornado**'))).toContain('0.4 km E');
  });

  it('converts measured hail and wind magnitudes', async () => {
    const file: StormReportFile = {
      trimmed: false,
      skippedRows: 0,
      reports: [
        { kind: 'hail', hhmm: '1800', magnitude: '175', location: 'Here', county: 'Vernon', state: 'MO', lat: 37.84, lon: -94.35, comments: '' },
        { kind: 'wind', hhmm: '1805', magnitude: '58', location: 'There', county: 'Vernon', state: 'MO', lat: 37.85, lon: -94.35, comments: '' },
      ],
    };
    const imperial = await call({ ...NEVADA_MO, start_date: '2025-04-02', end_date: '2025-04-02' }, spcWith(published(file)));
    expect(imperial).toContain('**Hail** (1.75 in)');
    expect(imperial).toContain('**Damaging wind** (58 mph)');
    const metric = await call({ ...NEVADA_MO, start_date: '2025-04-02', end_date: '2025-04-02', units: 'metric' }, spcWith(published(file)));
    expect(metric).toContain('**Hail** (44 mm)');
    expect(metric).toContain('**Damaging wind** (93 km/h)');
  });

  it('a runaway digit magnitude renders as not measured, never Infinity (diff-review codex-m1)', async () => {
    const huge = '9'.repeat(400);
    const file: StormReportFile = {
      trimmed: false,
      skippedRows: 0,
      reports: [
        { kind: 'wind', hhmm: '1800', magnitude: huge, location: 'Here', county: 'Vernon', state: 'MO', lat: 37.84, lon: -94.35, comments: '' },
        { kind: 'hail', hhmm: '1801', magnitude: huge, location: 'There', county: 'Vernon', state: 'MO', lat: 37.85, lon: -94.35, comments: '' },
      ],
    };
    const text = await call({ ...NEVADA_MO, start_date: '2025-04-02', end_date: '2025-04-02' }, spcWith(published(file)));
    expect(text).toContain('**Damaging wind** (speed not measured)');
    expect(text).toContain('**Hail** (size not reported)');
    expect(text).not.toContain('Infinity');
  });

  it('a point with nothing within the radius renders the empty line under the caveat', async () => {
    const text = await call({ ...FAR_FROM_REPORTS, start_date: '2025-04-02', end_date: '2025-04-02' }, spcWith(published(FIXTURE)));
    expect(text).toContain(CAVEAT);
    expect(text).toContain('\n### 2025-04-02\nNo storm reports within 25 miles.\n');
  });

  it('a failed day says so beside a successful day, and warns only when unlogged', async () => {
    const spc = spcWith((day) =>
      day === '2025-04-03' ? Promise.reject(new Error('SPC storm reports are not available')) : published(FIXTURE)()
    );
    const text = await call({ ...NEVADA_MO, start_date: '2025-04-02', end_date: '2025-04-03' }, spc);
    expect(text).toContain('Storm reports could not be retrieved for 2025-04-03.');
    expect(text).not.toContain('No storm reports within');
    const warns = warnSpy.mock.calls.filter((c) => String(c[0]).startsWith('SPC storm reports unavailable'));
    expect(warns).toHaveLength(1);
    expect(JSON.stringify(warns[0])).not.toMatch(/2025-04-03|37\.8|94\.3|http|not available/);

    warnSpy.mockClear();
    const marked = new Error('SPC storm reports are not available');
    markLogged(marked);
    await call({ ...NEVADA_MO, start_date: '2025-04-03', end_date: '2025-04-03' }, spcWith(() => Promise.reject(marked)));
    expect(warnSpy.mock.calls.filter((c) => String(c[0]).startsWith('SPC storm reports unavailable'))).toHaveLength(0);
  });

  it('a not-published day renders its own line, never the empty line', async () => {
    const text = await call(
      { ...NEVADA_MO, start_date: '2025-04-02', end_date: '2025-04-02' },
      spcWith(() => Promise.resolve({ status: 'not-published' }))
    );
    expect(text).toContain('SPC published no storm report file for 2025-04-02.');
    expect(text).not.toContain('No storm reports within');
  });

  it('a report day that has not started yet is said as that, with no request', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2025-04-03T00:30:00Z'));
    try {
      const spc = spcWith(published(FIXTURE));
      const text = await call({ ...NEVADA_MO, start_date: '2025-04-02', end_date: '2025-04-03' }, spc);
      expect(spc.getStormReports.mock.calls).toEqual([['2025-04-01'], ['2025-04-02']]);
      expect(text).toContain('The SPC report day for 2025-04-03 has not started yet; it begins at 12:00 UTC on 2025-04-03.');
      expect(text).not.toContain('SPC published no storm report file for 2025-04-03');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['2025-04-03T11:59:00Z', ' so far; this report day ends at 12:00 UTC on 2025-04-03', '\n*These are the reports so far; this report day ends at 12:00 UTC on 2025-04-03.*\n'],
    ['2025-04-03T12:00:00Z', '', '']
  ])('at %s the report day of 2025-04-02 says whether it still runs', async (now, words, line) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
    try {
      const day = { start_date: '2025-04-02', end_date: '2025-04-02' };
      const empty = await call({ ...FAR_FROM_REPORTS, ...day }, spcWith(published(FIXTURE)));
      expect(empty).toContain(`\n### 2025-04-02\nNo storm reports within 25 miles${words}.\n`);
      const listed = await call({ ...NEVADA_MO, ...day }, spcWith(published(FIXTURE)));
      expect(listed).toContain('- **');
      expect(listed.includes('so far')).toBe(line !== '');
      expect(listed).toContain(line);
      const none = await call({ ...NEVADA_MO, ...day }, spcWith(() => Promise.resolve({ status: 'not-published' })));
      expect(none).toContain(`SPC published no storm report file for 2025-04-02${words}.\n`);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['2025-04-03T11:59:59.999Z', ' The day is still in progress: this report day ends at 12:00 UTC on 2025-04-03.'],
    ['2025-04-03T12:00:00Z', '']
  ])('at %s a day whose file failed or was cut says whether it still runs, and never that it is empty', async (now, open) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
    const trimmed: StormReportFile = { reports: [], trimmed: true, skippedRows: 0 };
    const day = { start_date: '2025-04-02', end_date: '2025-04-02' };
    const failed = await call({ ...NEVADA_MO, ...day }, spcWith(() => Promise.reject(new Error('down'))));
    expect(failed).toContain(`\n### 2025-04-02\nStorm reports could not be retrieved for 2025-04-02.${open}\n`);
    expect(failed).toContain('Storm reports could not be retrieved for 2025-04-01.\n');
    const cut = await call({ ...NEVADA_MO, ...day }, spcWith(published(trimmed)));
    expect(cut).toContain(`\n### 2025-04-02\n*The SPC file for 2025-04-02 held more than 5,000 reports, so none of them is listed. This does not mean that there were no reports.${open}*\n`);
    for (const text of [failed, cut]) expect(text).not.toContain('No storm reports within');
    // The night before a date is a day of its own, and can be the open one.
    if (open !== '') {
      const next = { start_date: '2025-04-03', end_date: '2025-04-03' };
      const nights = await call({ ...NEVADA_MO, ...next }, spcWith(() => Promise.reject(new Error('down'))));
      expect(nights).toContain(`on 2025-04-03)\nStorm reports could not be retrieved for 2025-04-02.${open}\n`);
    }
  });

  it('a trimmed file with nothing nearby renders the trim note, never the empty line (G8)', async () => {
    const trimmed: StormReportFile = { reports: [], trimmed: true, skippedRows: 0 };
    const text = await call({ ...NEVADA_MO, start_date: '2025-04-02', end_date: '2025-04-02' }, spcWith(published(trimmed)));
    expect(text).toContain('held more than 5,000 reports');
    expect(text).not.toContain('No storm reports within');
  });

  it('a comment with an embedded newline renders on one line', async () => {
    const file: StormReportFile = {
      trimmed: false,
      skippedRows: 0,
      reports: [
        { kind: 'tornado', hhmm: '1300', magnitude: 'EF2', location: 'Here', county: 'Vernon', state: 'MO', lat: 37.84, lon: -94.35, comments: 'line one\n## forged heading' },
      ],
    };
    const text = await call({ ...NEVADA_MO, start_date: '2025-04-02', end_date: '2025-04-02' }, spcWith(published(file)));
    const row = text.split('\n').find((l) => l.startsWith('- **Tornado** (EF2)'));
    expect(row).toContain('line one ## forged heading');
    expect(text.split('\n').some((l) => l.startsWith('## forged'))).toBe(false);
  });

  it('renders on the NOAA path and on the NOAA -> Open-Meteo fallback', async () => {
    const day = recentDate(2);
    const args = { ...NEVADA_MO, start_date: day, end_date: day };
    const noaaText = await call(args, spcWith(published(FIXTURE)));
    expect(noaaText).toContain('## Storm Reports (NOAA SPC, preliminary)');
    const fallbackText = await call(args, spcWith(published(FIXTURE)), fakes(new DataNotFoundError('NOAA', 'no stations')));
    expect(fallbackText).toContain('## Storm Reports (NOAA SPC, preliminary)');
  });

  it('a primary failure still throws and renders no section', async () => {
    const f = fakes();
    f.openMeteo.getHistoricalWeather.mockRejectedValue(new ServiceUnavailableError('OpenMeteo'));
    await expect(
      call({ ...NEVADA_MO, start_date: '2025-04-02', end_date: '2025-04-02' }, spcWith(published(FIXTURE)), f)
    ).rejects.toThrow();
  });

  it('an Aleutian point renders local time in its own zone, unmoved by the process zone (G162, G176)', async () => {
    const file: StormReportFile = {
      trimmed: false,
      skippedRows: 0,
      reports: [{ kind: 'wind', hhmm: '0300', magnitude: '60', location: 'Atka', county: 'Aleutians West', state: 'AK', lat: 52.2, lon: -174.2, comments: '' }],
    };
    const original = process.env.TZ;
    const inAdak = () => {
      const f = fakes();
      f.openMeteo.getHistoricalWeather.mockResolvedValue({ ...archiveResponse(), utc_offset_seconds: -32400, timezone: 'America/Adak' });
      return f;
    };
    /** The clock of this computer. Luxon keeps the zone it saw first, so its caches go too (G303). */
    const setHost = (zone: string | undefined): string => {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
      Settings.resetCaches();
      return DateTime.fromISO('2026-06-01T18:00Z').toISODate() ?? '';
    };
    try {
      expect(setHost('UTC')).toBe('2026-06-01');
      const first = await call({ ...ATKA, start_date: '2025-04-02', end_date: '2025-04-02' }, spcWith(published(file)), inAdak());
      expect(setHost('Asia/Tokyo')).toBe('2026-06-02');
      const second = await call({ ...ATKA, start_date: '2025-04-02', end_date: '2025-04-02' }, spcWith(published(file)), inAdak());
      const row = (t: string) => t.split('\n').find((l) => l.startsWith('- **Damaging wind**'));
      expect(row(first)).toMatch(/03:00 UTC \(\d{1,2}:\d{2} [AP]M HA[DS]T\)/);
      expect(row(first)).toBe(row(second));
      expect(row(first)).not.toMatch(/[\u202f\u00a0]/);
    } finally {
      setHost(original);
    }
  });
});
