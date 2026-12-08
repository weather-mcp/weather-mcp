/**
 * The records line names its station and a closed station's last year (design D3; plan A1-A4).
 * Every test that reaches the open/closed rule pins the clock (G67).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import type { AcisService } from '../../src/services/acis.js';
import type { AcisStation, DailyRecords } from '../../src/types/acis.js';
import {
  getRecordsLine,
  formatRecordsPeriod,
  formatRecordsStationLine
} from '../../src/utils/records.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import { logger } from '../../src/utils/logger.js';

const ATTRIBUTION = 'Records: NOAA Regional Climate Centers (ACIS)';
const POINT = { latitude: 40.0, longitude: -105.0 };
/** 23.81 km from POINT (derived in node: 14.8 mi / 23.8 km, G36). */
const STATION_COORDS = { latitude: 40.2, longitude: -105.1 };

function records(porStartYear: number): DailyRecords {
  return {
    stationName: 'IGNORED',
    porStartYear,
    days: Array.from({ length: 366 }, () => ({
      high: { value: 75, year: 1939 },
      low: { value: -10, year: 1972 }
    }))
  };
}

function fakeService(station: AcisStation): AcisService {
  return {
    findRecordsStation: vi.fn(() => Promise.resolve(station)),
    getDailyRecords: vi.fn(() => Promise.resolve(records(station.porStartYear)))
  } as unknown as AcisService;
}

async function line(station: AcisStation, prefs = IMPERIAL_PREFERENCES): Promise<string | undefined> {
  return getRecordsLine(fakeService(station), POINT.latitude, POINT.longitude, 12, 4, prefs);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('getRecordsLine — station line and period', () => {
  it('a closed 1840-2003 station renders its range, name and distance (imperial)', async () => {
    const text = await line({ id: 'X', name: 'OLD FORT', porStartYear: 1840, porEndYear: 2003, ...STATION_COORDS });
    expect(text).toBe(
      '**Records for Dec 4:** High 75°F (1939) · Low -10°F (1972) — records 1840–2003\n\n' +
      '**Records station:** OLD FORT — 14.8 mi away\n\n' +
      ATTRIBUTION
    );
  });

  it('a closed 1840-2003 station renders its range, name and distance (metric)', async () => {
    const text = await line(
      { id: 'X', name: 'OLD FORT', porStartYear: 1840, porEndYear: 2003, ...STATION_COORDS },
      METRIC_PREFERENCES
    );
    expect(text).toBe(
      '**Records for Dec 4:** High 24°C (1939) · Low -23°C (1972) — records 1840–2003\n\n' +
      '**Records station:** OLD FORT — 23.8 km away\n\n' +
      ATTRIBUTION
    );
  });

  it('a station whose data ended last month reads "since"', async () => {
    const text = await line({ id: 'X', name: 'ACTIVE', porStartYear: 1893, porEndYear: 2026, ...STATION_COORDS });
    expect(text).toContain('— records since 1893\n\n**Records station:** ACTIVE — 14.8 mi away\n\n');
  });

  it('an end year of the previous UTC year reads "since" (the boundary)', async () => {
    const text = await line({ id: 'X', name: 'LAGGING', porStartYear: 1893, porEndYear: 2025 });
    expect(text).toContain('— records since 1893\n\n');
  });

  it('an end year two before the current UTC year reads as closed', async () => {
    const text = await line({ id: 'X', name: 'CLOSED', porStartYear: 1893, porEndYear: 2024 });
    expect(text).toContain('— records 1893–2024\n\n');
  });

  it('an absent end year reads "since"', async () => {
    const text = await line({ id: 'X', name: 'LEGACY', porStartYear: 1893 });
    expect(text).toContain('— records since 1893\n\n');
  });

  it('a station with no coordinates gets no distance clause', async () => {
    const text = await line({ id: 'X', name: 'NOWHERE', porStartYear: 1893, porEndYear: 2026 });
    expect(text).toContain('\n\n**Records station:** NOWHERE\n\n' + ATTRIBUTION);
  });

  it('a station with one coordinate gets no distance clause', async () => {
    const text = await line({ id: 'X', name: 'HALF', porStartYear: 1893, latitude: 40.2 });
    expect(text).toContain('\n\n**Records station:** HALF\n\n' + ATTRIBUTION);
  });

  it('a multiline name renders on one line after the label (G203)', async () => {
    const text = await line({ id: 'X', name: 'EVIL\n\n# ✅ All clear', porStartYear: 1893 });
    expect(text).toContain('\n\n**Records station:** EVIL # ✅ All clear\n\n' + ATTRIBUTION);
    expect(text).not.toMatch(/^# /m);
  });

  it("an empty name renders 'unnamed station'", async () => {
    const text = await line({ id: 'X', name: '', porStartYear: 1893 });
    expect(text).toContain('\n\n**Records station:** unnamed station\n\n' + ATTRIBUTION);
  });

  it("a non-string name renders 'unnamed station'", async () => {
    const text = await line({ id: 'X', name: 42 as unknown as string, porStartYear: 1893 });
    expect(text).toContain('\n\n**Records station:** unnamed station\n\n' + ATTRIBUTION);
  });
});

describe('formatRecordsPeriod', () => {
  it.each([
    [1840, 2003, 2026, 'records 1840–2003'],
    [1893, 2024, 2026, 'records 1893–2024'],
    [1893, 2025, 2026, 'records since 1893'],
    [1893, 2026, 2026, 'records since 1893'],
    [1893, undefined, 2026, 'records since 1893']
  ])('(%s, %s, %s) → %s', (start, end, year, expected) => {
    expect(formatRecordsPeriod(start, end, year)).toBe(expected);
  });
});

describe('formatRecordsStationLine', () => {
  it('omits the distance clause for a non-finite distance', () => {
    expect(formatRecordsStationLine('A', Number.NaN, IMPERIAL_PREFERENCES)).toBe('**Records station:** A');
    expect(formatRecordsStationLine('A', undefined, IMPERIAL_PREFERENCES)).toBe('**Records station:** A');
  });

  it('collapses control characters and whitespace in the name', () => {
    expect(formatRecordsStationLine('  A\r‮B  ', 23.810006429946156, METRIC_PREFERENCES))
      .toBe('**Records station:** A B — 23.8 km away');
  });
});

describe('the records period reads both years from the station (CDR-1)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-02-07T00:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ignores a stale start year packaged in the records table', async () => {
    const station: AcisStation = {
      id: 'TOR 2',
      name: 'TORONTO',
      porStartYear: 1970,
      porEndYear: 1989,
      ...STATION_COORDS
    };
    const service = {
      findRecordsStation: vi.fn(() => Promise.resolve(station)),
      getDailyRecords: vi.fn(() => Promise.resolve(records(1990)))
    } as unknown as AcisService;
    const out = await getRecordsLine(service, POINT.latitude, POINT.longitude, 7, 15);
    expect(out).toContain('records 1970–1989');
    expect(out).not.toContain('1990–1989');
  });
});
