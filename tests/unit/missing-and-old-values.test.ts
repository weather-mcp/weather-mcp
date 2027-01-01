/** What is missing, over or old is said: cancelled and ended US alerts, tide gaps, a lake's name, old and forecast pictures. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { resolveCriticalAlertBanner } from '../../src/handlers/criticalAlertBanner.js';
import { formatWeatherImageryResponse } from '../../src/handlers/weatherImageryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { WeatherImageryResponse } from '../../src/types/imagery.js';
import { shouldUseNOAAMarine } from '../../src/utils/geography.js';
import { formatModelledSection } from '../../src/utils/modelledTide.js';
import { classifyCoopsBody, formatTideLines, type NearestStation } from '../../src/utils/tides.js';

const NOW = Date.parse('2027-01-01T14:10:00Z');
const GAP = 'Some hours have no value, so a high or low water may be missing here.';
const none = {} as never;
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
afterEach(() => void vi.useRealTimers());

const noaa = (alerts: object[]): NOAAService => ({
  getStations: async () => ({ features: [{ properties: { timeZone: 'America/Chicago' } }] }),
  getAlerts: async () => ({ updated: '2027-01-01T14:00:00Z', features: alerts.map(properties => ({ properties })) })
}) as unknown as NOAAService;
const TULSA = { latitude: 36.15, longitude: -95.99, country_code: 'US' };
const TORNADO = { event: 'Tornado Warning', severity: 'Extreme', urgency: 'Immediate', certainty: 'Observed', messageType: 'Alert', status: 'Actual' };
const CANCEL = { ...TORNADO, event: 'Evacuation Immediate', urgency: 'Past', messageType: 'Cancel' };

describe('US alerts that are cancelled or over', () => {
  const headline = async (alerts: object[]): Promise<string | undefined> =>
    (await handleGetAlerts(TULSA, noaa(alerts), none, none)).content[0].text.split('\n').find(line => /^(⚠️|ℹ️|✅)/.test(line));

  it('a cancellation is counted apart, and alone it is no active alert and no all-clear', async () => {
    expect(await headline([TORNADO, CANCEL])).toBe('⚠️ **1 active alert found**, and 1 cancelled');
    expect(await headline([CANCEL, CANCEL])).toBe(
      'ℹ️ **Every alert message for this location is a cancellation (2 messages).** *They are listed below. This is not an all-clear.*');
    expect(await headline([TORNADO])).toBe('⚠️ **1 active alert found**');
  });

  it('a cancellation beside a test: each has a sentence of its own', async () => {
    const test = { ...TORNADO, status: 'Test' };
    expect(await headline([CANCEL, test])).toBe(
      'ℹ️ **Every real alert message for this location is a cancellation (1 message).** *It is listed below. This is not an all-clear.* ' +
      'The list also has 1 message marked Test that is not a real alert.');
    expect(await headline([TORNADO, CANCEL, test])).toBe('⚠️ **1 active alert found**, and 1 cancelled, and 1 message marked Test that is not a real alert');
  });

  it('the banner leaves out an alert only when both of its ends are past', async () => {
    const banner = (ends: unknown, expires: unknown): Promise<string> =>
      resolveCriticalAlertBanner(noaa([{ ...TORNADO, ends, expires }]), TULSA as never, 'America/Chicago');
    const PAST = '2027-01-01T08:05:00-06:00';
    const LATER = '2027-01-01T09:05:00-06:00';
    expect(await banner(PAST, PAST)).toBe('');
    for (const [ends, expires] of [[LATER, PAST], [PAST, LATER], [null, PAST], ['soon', PAST], [PAST, undefined]]) {
      expect(await banner(ends, expires)).toContain('🚨');
    }
  });
});

describe('a tide list with a value missing', () => {
  const HOUR = 3_600_000;
  const first = Date.parse('2027-01-01T13:00:00Z');
  const modelled = (missing: number[]): string => {
    const stamps = Array.from({ length: 56 }, (_, i) => first + i * HOUR);
    return formatModelledSection(
      { tide: { stamps, heights: stamps.map((_, i) => (missing.includes(i) ? null : Math.cos((i - 4) * Math.PI / 6.2))) }, suppressTideList: false }, NOW, 'UTC');
  };

  it('modelled: says so below the list, for a gap in the window only', () => {
    expect(modelled([])).toContain('- High:');
    expect(modelled([])).not.toContain(GAP);
    expect(modelled([15, 16, 17, 18])).toMatch(new RegExp(`\\n- [^\\n]*\\n${GAP}\\n\\*In straits`));
    expect(modelled([55])).not.toContain(GAP);
  });

  it('modelled: an hour that is absent counts as one without a value, at both ends', () => {
    vi.setSystemTime('2027-01-02T02:10:00Z');
    const start = Date.parse('2027-01-02T01:00:00Z');
    const list = (from: number, to: number, empty?: number): string => {
      const hours = Array.from({ length: to - from }, (_, i) => from + i);
      return formatModelledSection({
        tide: { stamps: hours.map(i => start + i * HOUR), heights: hours.map(i => (i === empty ? null : Math.cos((i - 1) * Math.PI / 6))) }, suppressTideList: false
      }, Date.now(), 'UTC');
    };
    const count = (text: string): number => text.match(/^- (High|Low):/gm)?.length ?? 0;
    expect([count(list(0, 56)), list(0, 56).includes(GAP)]).toEqual([9, false]);
    for (const text of [list(0, 56, 50), list(0, 50), list(1, 56)]) expect([count(text), text.includes(GAP)]).toEqual([8, true]);
    expect(list(0, 51)).not.toContain(GAP);
  });

  it('CO-OPS: a row that could not be read is said, and a whole list is as before', () => {
    const near = { station: { id: '1', name: 'Pier' }, distanceKm: 1, bearing: 0 } as unknown as NearestStation;
    const lines = (middle: string | null): string => {
      const outcome = classifyCoopsBody({ predictions: [
        { t: '2027-01-01 18:00', v: '4.1', type: 'H' }, { t: '2027-01-02 00:00', v: middle, type: 'L' }, { t: '2027-01-02 06:00', v: '4.3', type: 'H' }
      ] });
      if (outcome.kind !== 'data' || outcome.product !== 'predictions') throw new Error('no list');
      return formatTideLines(near, outcome.predictions, NOW, 'UTC', outcome.rowsSkipped);
    };
    expect(lines(null)).toContain('Some entries could not be read, so a high or low water may be missing here.');
    expect(lines(null)).not.toContain(GAP);
    expect(lines('0.2')).not.toContain('may be missing');
  });
});

describe('the name of the water', () => {
  it('is Lake St. Clair there, and Lake Erie south of Detroit as before', () => {
    expect(shouldUseNOAAMarine(42.45, -82.7)).toEqual({ useNOAA: true, region: 'Lake St. Clair', source: 'great-lakes' });
    expect(shouldUseNOAAMarine(41.9, -82.7).region).toBe('Lake Erie');
    expect(shouldUseNOAAMarine(42.2, -83.1).region).toBe('Lake Erie');
  });
});

describe('pictures', () => {
  const answer = (over: Partial<WeatherImageryResponse>): string => formatWeatherImageryResponse({
    type: 'satellite', location: { latitude: 40, longitude: -80 }, coverage: 'x', source: 's', animated: false, generatedAt: new Date(NOW), frames: [], ...over
  } as WeatherImageryResponse);
  const satellite = (hours: number): string =>
    answer({ frames: [{ url: 'https://example.com/a.png', timestamp: new Date(NOW), scanTime: new Date(NOW - hours * 3_600_000) }] });

  it('a satellite picture from 3 hours on is not called current', () => {
    const old = satellite(72);
    expect(old).toContain('## 📸 Latest Satellite Picture Received\n\n⚠️ **This satellite picture is old and does not show the present state.**');
    expect(old).toContain('(about 3 days old, as the tile service');
    expect(old).not.toContain('Current Imagery');
    expect(satellite(3)).toContain('(about 3 h 0 min old');
    expect(satellite(3)).toContain('is old');
    expect(satellite(2.99)).toContain('## 📸 Current Imagery\n\n**Scan time:**');
    expect(satellite(2.99)).toContain('(about 179 min old');
  });

  it('a radar forecast frame says so in its heading, and an observed one is as before', () => {
    const frame = (minutes: number, forecast?: true): WeatherImageryResponse['frames'][number] =>
      ({ url: 'https://example.com/r.png', timestamp: new Date(NOW + minutes * 60_000), ...(forecast && { forecast }) });
    const headings = answer({ type: 'radar', animated: true, frames: [frame(-10), frame(0), frame(30, true)] }).match(/^### .*$/gm) ?? [];
    expect(headings.map(heading => heading.endsWith(' (forecast)'))).toEqual([false, false, true]);
  });
});
