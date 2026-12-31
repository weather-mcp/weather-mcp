/**
 * NOAA historical observations: a member without a readable timestamp is skipped
 * and disclosed, never rendered as "Invalid Date" and never thrown on. Driven
 * through handleGetHistoricalWeather (G45).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

afterEach(() => {
  vi.useRealTimers();
});

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const SEATTLE_RANGE = { start_date: '2025-11-07', end_date: '2025-11-09' };
const CLOCK = '2025-11-09T12:00:00Z';

function noaaFeature(timestamp: string) {
  return {
    properties: {
      timestamp,
      temperature: { unitCode: 'wmoUnit:degC', value: 20 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      textDescription: 'Clear',
    },
  };
}

const GOOD_A = noaaFeature('2025-11-08T03:00:00Z');
const GOOD_B = noaaFeature('2025-11-07T20:00:00Z');

async function run(features: unknown[]) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(CLOCK));
  const noaa = { getHistoricalObservations: vi.fn().mockResolvedValue({ features }) };
  const openMeteo = { getHistoricalWeather: vi.fn(), getWeatherDescription: vi.fn() };
  const result = await handleGetHistoricalWeather(
    { ...SEATTLE, ...SEATTLE_RANGE },
    noaa as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  expect(openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
  return { result, text: result.content.map(b => b.text).join('\n') };
}

const headings = (text: string): number => text.split('\n').filter(l => l.startsWith('## ')).length;

describe('NOAA historical output with unusable observation members', () => {
  it('skips a leading null and discloses one dropped member', async () => {
    const { text } = await run([null, GOOD_A, GOOD_B]);
    expect(text).toContain('**Number of observations:** 2');
    expect(text).toContain("*1 observation in NOAA's answer could not be read and is not shown.*");
    expect(headings(text)).toBe(2);
    expect(text).not.toContain('## Invalid Date');
    expect(text).not.toContain('Invalid Date');
  });

  it('counts several dropped members and keeps the stale note off Invalid Date', async () => {
    const { text } = await run([GOOD_B, { properties: {} }, { properties: { timestamp: 'x' } }]);
    expect(text).toContain('**Number of observations:** 1');
    expect(text).toContain("*2 observations in NOAA's answer could not be read and are not shown.*");
    expect(headings(text)).toBe(1);
    expect(text).not.toContain('Invalid Date');
  });

  it('says of an all-bad list how many there were, unlike an empty list, with no isError', async () => {
    const bad = await run([null, {}]);
    const empty = await run([]);
    expect(bad.text).toBe(
      'No observation can be shown for the specified date range (2025-11-07 to 2025-11-09). NOAA sent 2 observations, but none of them could be read.'
    );
    expect(empty.text).toContain('No historical observations found for the specified date range (');
    expect(bad.result).not.toHaveProperty('isError');
  });

  it('renders no disclosure for a well-formed list and keeps the header block intact', async () => {
    const { text } = await run([GOOD_A, GOOD_B]);
    expect(text).not.toMatch(/could not be read/);
    expect(text).toContain(
      '- **Data source:** NOAA Real-time API\n- **Timezone:** America/Los_Angeles\n\n' +
      '*These reports are shown without precipitation amounts and wind gusts; that does not mean there were none.*\n\n## '
    );
  });

  it('places the disclosure after the Timezone line and before the first heading', async () => {
    const { text } = await run([GOOD_A, null, GOOD_B]);
    const tz = text.indexOf('**Timezone:**');
    const note = text.indexOf('could not be read');
    const heading = text.indexOf('\n## ');
    expect(tz).toBeGreaterThan(-1);
    expect(tz).toBeLessThan(note);
    expect(note).toBeLessThan(heading);
  });

  it('drops an ISO-shaped timestamp that does not parse, with no Invalid Date', async () => {
    const { text } = await run([GOOD_A, noaaFeature('2026-12-09T29:00:00Z'), GOOD_B]);
    expect(text).toContain('**Number of observations:** 2');
    expect(text).toContain("*1 observation in NOAA's answer could not be read and is not shown.*");
    expect(headings(text)).toBe(2);
    expect(text).not.toContain('Invalid Date');
  });

  const zoneTime = (iso: string): string =>
    new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });

  it('names the newest usable member in the stale note on a partial list', async () => {
    const first = '2025-11-07T20:00:00Z';
    const newest = '2025-11-08T20:30:00+00:00';
    const { text } = await run([null, noaaFeature(first), noaaFeature(newest)]);
    expect(text).toContain(
      `*Observations end ${zoneTime(newest)}; the reporting station may have gone offline.*`
    );
    expect(text).not.toContain(`*Observations end ${zoneTime(first)};`);
  });

  it('omits the stale note on a partial list whose newest usable member is recent', async () => {
    const { text } = await run([null, noaaFeature('2025-11-07T20:00:00Z'), noaaFeature('2025-11-09T11:30:00Z')]);
    expect(text).toContain('**Number of observations:** 2');
    expect(text).not.toContain('the reporting station may have gone offline');
  });
});
