/**
 * get_alerts: the headline says how many of the warnings it counts begin later. The count, the blocks and their order
 * stay, and a start that is not certain is not counted. MET Norway's own list and the recorded MeteoAlarm feeds are
 * in alerts-arctic, alerts-norway-fallback, alerts-norway-point and alerts-point-outlines.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

type Props = Record<string, unknown>;

const NOW = '2026-12-31T20:00:00Z';
const BEGUN = '2026-12-31T12:00:00-07:00';
const LATER = '2026-12-31T13:00:01-07:00';
const END = '2027-01-02T00:00:00-07:00';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

async function ask(point: Props, country: string, noaa: object, meteoAlarm: object): Promise<string> {
  const result = await handleGetAlerts(
    point,
    noaa as unknown as NOAAService,
    { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    meteoAlarm as unknown as MeteoAlarmService,
    {} as unknown as GeoMetService,
    nominatimAnswering(country),
    { isKeyAvailable: () => false } as unknown as GoogleWeatherService
  );
  return result.content[0].text;
}

const headlineOf = (text: string): string[] => text.split('\n').filter(line => line.startsWith('⚠️ **'));

describe('NWS', () => {
  const alert = (onset: unknown, over: Props = {}): Props => ({
    event: 'Winter Storm Watch', headline: 'Winter Storm Watch', severity: 'Severe', urgency: 'Future', certainty: 'Possible',
    status: 'Actual', messageType: 'Alert', areaDesc: 'Eagle', sent: '2026-12-31T10:00:00-07:00',
    effective: '2026-12-31T10:00:00-07:00', expires: END, ends: END, ...(onset === undefined ? {} : { onset }), ...over
  });
  const nws = (alerts: Props[], args: Props = {}): Promise<string> =>
    ask({ latitude: 39.5, longitude: -106.4, ...args }, 'us', {
      getStations: vi.fn(async () => ({ features: [{ properties: { timeZone: 'America/Denver' } }] })),
      getAlerts: vi.fn(async () => ({ updated: NOW, features: alerts.map(properties => ({ properties })) }))
    }, {});

  it.each<[string, Props[], string]>([
    ['one, later', [alert(LATER)], '⚠️ **1 active alert found** (it begins later)'],
    ['one, begun', [alert(BEGUN)], '⚠️ **1 active alert found**'],
    ['one that begins at this moment', [alert('2026-12-31T13:00:00-07:00')], '⚠️ **1 active alert found**'],
    ['one of two', [alert(BEGUN), alert(LATER)], '⚠️ **2 active alerts found** (1 of them begins later)'],
    ['two of three', [alert(LATER), alert(BEGUN), alert(LATER)], '⚠️ **3 active alerts found** (2 of them begin later)'],
    ['all', [alert(LATER), alert(LATER)], '⚠️ **2 active alerts found** (all of them begin later)'],
    ['no start, one without an offset, and no date', [alert(undefined), alert('2027-01-01T12:00:00'), alert('soon')], '⚠️ **3 active alerts found**'],
    ['a hazard that ends before it begins, and one that ends at its start', [alert(LATER, { ends: BEGUN }), alert(LATER, { ends: LATER })],
      '⚠️ **2 active alerts found**'],
    ['a message that ends before the hazard begins', [alert(LATER, { expires: '2026-12-31T13:00:00.500-07:00' })], '⚠️ **1 active alert found** (it begins later)'],
    ['no end, and an end that is no date', [alert(LATER, { ends: null }), alert(LATER, { ends: 'soon' })], '⚠️ **2 active alerts found** (all of them begin later)'],
    ['a later cancellation and a later test are not named as later, and are counted apart',
      [alert(BEGUN), alert(LATER, { messageType: 'Cancel' }), alert(LATER, { status: 'Test' })],
      '⚠️ **1 active alert found**, and 1 cancelled, and 1 message marked Test that is not a real alert'],
  ])('%s', async (_label, alerts, line) => {
    expect(headlineOf(await nws(alerts))).toEqual([line]);
  });

  it('takes nothing else out of the answer and changes nothing else in it', async () => {
    const text = await nws([alert(LATER), alert(BEGUN)]);
    expect(text.match(/Winter Storm Watch\*\*/g)).toHaveLength(2);
    expect(text).not.toContain('✅');
    const plain = await nws([alert('soon'), alert(BEGUN)]);
    const rest = (answer: string): string[] => answer.split('\n').filter(line => !/^⚠️ \*\*|Onset/.test(line));
    expect(rest(text)).toEqual(rest(plain));
  });

  it('a list that also has ended alerts has no count, and so no such words', async () => {
    expect(await nws([alert(LATER)], { active_only: false })).not.toMatch(/begins? later/);
  });
});

describe('MeteoAlarm', () => {
  const warning = (onset: string | undefined, over: Props = {}): Props => ({
    event: 'Snow', headline: 'Snow', severity: 'Moderate', urgency: 'Future', certainty: 'Likely', colour: 'yellow', level: 2,
    areaDesc: 'Harz', areas: ['Harz'], sent: '2026-12-31T08:00:00+00:00', expires: '2027-01-01T12:00:00+00:00', senderName: 'DWD',
    ...(onset === undefined ? {} : { onset }), ...over
  });
  const feed = (warnings: Props[]): Promise<string> =>
    ask({ latitude: 52, longitude: 10 }, 'de', {}, { getWarnings: vi.fn(async () => warnings) });

  it('counts the certain starts alone: a message with a second part can have begun with it', async () => {
    const line = '⚠️ **3 active warnings for Germany**';
    expect(headlineOf(await feed([warning(BEGUN), warning(LATER), warning(LATER, { areaDesc: ['Eifel'] })]))).toEqual([`${line} (2 of them begin later)`]);
    expect(headlineOf(await feed([warning(BEGUN), warning(undefined), warning(LATER, { otherBlocks: [] })]))).toEqual([line]);
  });

  it('does not count one that ends before it begins', async () => {
    expect(headlineOf(await feed([warning(LATER, { expires: NOW }), warning(LATER)]))).toEqual([
      '⚠️ **2 active warnings for Germany** (1 of them begins later)'
    ]);
  });
});
