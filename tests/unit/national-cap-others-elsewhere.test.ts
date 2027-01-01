/**
 * A feed that is matched by drawn area, where only country-level warnings are listed: the answer also says how many
 * warnings are in force elsewhere (plan-tour-3-warnings D3). At Jakarta on 1 January 2027 one warning with a cut
 * drawing was listed, and nothing said that 20 others were in force.
 */

import { describe, it, expect } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const PLACES: Record<string, { latitude: number; longitude: number }> = {
  id: { latitude: -6.2088, longitude: 106.8456 },
  in: { latitude: 28.61, longitude: 77.21 },
  mx: { latitude: 19.43, longitude: -99.13 },
  ar: { latitude: -54.8, longitude: -68.3 }
};

let serial = 0;
function warning(
  code: string,
  drawn: 'nowhere' | 'over' | 'beside' | 'elsewhere',
  more: Partial<NationalCapWarning> = {}
): NationalCapWarning {
  const { latitude: y, longitude: x } = PLACES[code];
  const box = (south: number): Array<[number, number]> =>
    [[south, x - 1], [south, x + 1], [south + 1, x + 1], [south + 1, x - 1], [south, x - 1]];
  const polygons = { nowhere: [], over: [box(y - 0.5)], beside: [box(y + 0.02)], elsewhere: [box(y + 5)] }[drawn];
  serial++;
  return {
    identifier: `w${serial}`, references: [], event: `Storm ${serial}`, severity: 'Moderate', areaDesc: [`Area ${serial}`],
    countryCode: code, polygons, ...(drawn === 'nowhere' && { polygonUnavailable: true }), ...more
  };
}

async function ask(code: string, warnings: NationalCapWarning[], detail = 'standard', more: Partial<NationalCapResult> = {}): Promise<string> {
  const cap = {
    getWarnings: async () => ({ warnings, unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false, ...more })
  } as unknown as NationalCapService;
  const result = await handleGetAlerts(
    { ...PLACES[code], detail }, {} as unknown as NOAAService, { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService, undefined, undefined, nominatimAnswering(code), undefined, cap
  );
  return result.content[0].text;
}

const lines = (text: string): string[] => text.split('\n').filter(line => line.includes('drawn elsewhere, not over'));
const many = (count: number, country = 'Indonesia'): string =>
  `⚠️ *${count} more active warnings in ${country} are drawn elsewhere, not over your location, and are not listed here. This is not an all-clear.*`;
const list = (code: string): NationalCapWarning[] =>
  [warning(code, 'nowhere'), ...Array.from({ length: 20 }, () => warning(code, 'elsewhere'))];

describe('only country-level warnings are listed', () => {
  it.each(['summary', 'standard', 'full'])('the 20 others are counted above them, at %s', async detail => {
    const text = await ask('id', list('id'), detail);
    expect(lines(text)).toEqual([many(20)]);
    expect(text.indexOf('drawn elsewhere, not over')).toBeLessThan(text.indexOf('**Country-level'));
    expect(text).not.toContain('✅');
  });

  it('in another such country', async () => {
    expect(lines(await ask('in', list('in')))).toEqual([many(20, 'India')]);
  });

  it('one other', async () => {
    expect(lines(await ask('id', [warning('id', 'nowhere'), warning('id', 'elsewhere')]))).toEqual([
      '⚠️ *1 more active warning in Indonesia is drawn elsewhere, not over your location, and is not listed here. This is not an all-clear.*'
    ]);
  });

  it('those that could not be read stay a count of their own', async () => {
    const text = await ask('id', list('id'), 'standard', { unavailableCount: 3 });
    expect(lines(text)).toEqual([many(20)]);
    expect(text).toContain('⚠️ *3 alerts in the BMKG feed could not be loaded');
  });

  it('one that names the place is listed below and not counted here', async () => {
    const named = warning('ar', 'elsewhere', { description: 'Viento en Tierra del Fuego.' });
    const text = await ask('ar', [warning('ar', 'nowhere'), named, warning('ar', 'elsewhere'), warning('ar', 'elsewhere')]);
    expect(lines(text)).toEqual([many(2, 'Argentina')]);
    expect(text).toContain(`**${named.event}**`);
  });
});

describe('no such line', () => {
  it('without another warning', async () => {
    expect(lines(await ask('id', [warning('id', 'nowhere')]))).toEqual([]);
  });

  it.each(['over', 'beside'] as const)('with a warning drawn %s the point', async drawn => {
    expect(lines(await ask('id', [warning('id', drawn), warning('id', 'nowhere'), warning('id', 'elsewhere')]))).toEqual([]);
  });

  it('in Mexico, where the others are listed', async () => {
    const text = await ask('mx', [warning('mx', 'nowhere'), warning('mx', 'elsewhere')]);
    expect(lines(text)).toEqual([]);
    expect(text).toContain('**Also in force in Mexico, not drawn over this point:**');
  });
});

describe('an area name that leaves an entity open at its end', () => {
  const areaDesc = ['&#9989', 'Centro'];

  it('prints no mark in the block of a warning', async () => {
    expect(await ask('id', [warning('id', 'over', { areaDesc })])).toContain('**Area:** & #9989; Centro\n');
  });

  it('nor in the list of warnings that are drawn elsewhere', async () => {
    expect(await ask('mx', [warning('mx', 'elsewhere', { areaDesc })])).toContain(', Moderate: & #9989; Centro\n');
  });
});
