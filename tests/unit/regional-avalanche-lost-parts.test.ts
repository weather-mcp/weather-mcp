/**
 * What a lost part of a file, or a lost file, can hide: a second bulletin for the region, and on an edge the level in force of
 * the other service. The files are recorded ones with one thing changed.
 */

import { describe, it, expect } from 'vitest';
import { regionalAvalancheParts } from '../../src/handlers/regionalAvalancheSection.js';
import { avalanchePlaceAt, type RegionalAnswer, type RegionalRead } from '../../src/utils/regionalAvalanche.js';
import {
  ITALIAN_DAY, ITALY_EVENING, LECCO,
  answerInItaly, readOf, recordedCaaml, withNext, withoutToday, type CaamlBody, type CaamlRow
} from '../helpers/regionalAvalancheFixture.js';

const LECCO_ID = 'IT-25-LC-01';
const rating = (mainValue: string) => ({ mainValue, validTimePeriod: 'all_day' });
const row = (regionID: string, mainValue: string, validTime: object): CaamlRow => ({ validTime, regions: [{ regionID }], dangerRatings: [rating(mainValue)] });
const file = (...bulletins: CaamlRow[]): CaamlBody => ({ bulletins });
const parts = (answer: RegionalAnswer) => regionalAvalancheParts(answer, 'standard', ITALY_EVENING, '24h', 'km');

describe('a number that is lost can be that of a second bulletin for the region', () => {
  const { today, next } = ITALIAN_DAY;
  const LOST = ['IT-255-LC-01', 'IT-25-LC-99', '', '?'];

  it.each(LOST)('Lecco, whose higher bulletin has the number %j, may be higher', regionID => {
    const body = recordedCaaml('lombardyDecember28');
    const holders = body.bulletins.filter(({ regions }) => (regions as Array<{ regionID: string }>).some(one => one.regionID === LECCO_ID));
    expect(holders).toHaveLength(2);
    const higher = holders.find(({ dangerRatings }) => JSON.stringify(dangerRatings).includes('considerable'))!;
    higher.regions = (higher.regions as Array<{ regionID: string }>).map(one => (one.regionID === LECCO_ID ? { regionID } : one));
    const answer = answerInItaly(LECCO, { 'IT-25': readOf('IT-25', body) });
    expect(answer).toMatchObject({ state: 'rated', mayBeHigher: true, bulletin: { levels: [{ level: 2 }, { level: 1 }] } });
    expect(parts(answer).section).toContain('so the danger may be higher');
  });

  it.each(LOST)('"no snow" beside a lost number %j says nothing, so the ✅ goes', regionID => {
    const known = file(row(LECCO_ID, 'no_snow', today), row('IT-25-VA-01', 'low', today));
    expect(answerInItaly(LECCO, { 'IT-25': readOf('IT-25', known) })).toMatchObject({ state: 'wordOnly', allClear: 'keep' });
    const lost = file(row(LECCO_ID, 'no_snow', today), row(regionID, 'high', today));
    expect(answerInItaly(LECCO, { 'IT-25': readOf('IT-25', lost) })).toMatchObject({ state: 'unread', allClear: 'unread' });
  });

  it('the same in the next bulletin', () => {
    const lost = file(row(LECCO_ID, 'low', next), row('?', 'high', next));
    const answer = answerInItaly(LECCO, { 'IT-25': withNext('IT-25', file(row(LECCO_ID, 'low', today)), lost) });
    expect(answer).toMatchObject({ state: 'rated', mayBeHigher: false, next: { state: 'rated', mayBeHigher: true } });
  });

  it('a number that is lost in the bulletin of the region itself changes nothing', () => {
    const own: CaamlRow = { ...row(LECCO_ID, 'low', today), regions: [{ regionID: LECCO_ID }, { regionID: '?' }] };
    expect(answerInItaly(LECCO, { 'IT-25': readOf('IT-25', file(own)) })).toMatchObject({ state: 'rated', mayBeHigher: false });
  });
});

describe('on the edge of two services, when the file of today of one cannot be read', () => {
  // Comelico (Veneto) and a region of Friuli.
  const EDGE = { latitude: 46.6345, longitude: 12.731 };
  const SIDES = [
    { read: 'IT-34', readId: 'IT-34-BL-03', failed: 'IT-36', failedId: 'IT-36-UD-02' },
    { read: 'IT-36', readId: 'IT-36-UD-02', failed: 'IT-34', failedId: 'IT-34-BL-03' }
  ] as const;
  const { today, next } = ITALIAN_DAY;

  for (const { read, readId, failed, failedId } of SIDES) {
    it.each([['high', 4], ['low', 1]] as const)(`the level in force of ${read} stands, and "%s" of ${failed} is for tomorrow`, (word, level) => {
      const reads: Record<string, RegionalRead> = {
        [read]: withNext(read, file(row(readId, 'considerable', today)), file(row(readId, 'moderate', next))),
        [failed]: withoutToday(failed, file(row(failedId, word, next)))
      };
      const answer = answerInItaly(EDGE, reads);
      expect(answer).toMatchObject({
        state: 'rated', region: { id: readId }, mayBeHigher: true, allClear: 'rated', bulletin: { levels: [{ level: 3 }] },
        todayUnread: [{ service: { id: failed } }],
        next: { state: 'rated', region: { id: level > 2 ? failedId : readId }, bulletin: { levels: [{ level: Math.max(level, 2) }] } }
      });
      const { topLine, section } = parts(answer);
      expect(topLine).toContain('3 Considerable (another level could not be read, so the danger may be higher), valid until 2026-12-29 00:00');
      expect(section).toContain('for today could not be read');
    });
  }

  it('with no level in force on either side, the level for tomorrow is shown as before', () => {
    const answer = answerInItaly(EDGE, {
      'IT-34': withoutToday('IT-34', file(row('IT-34-BL-03', 'low', next))), 'IT-36': withoutToday('IT-36', file(row('IT-36-UD-02', 'high', next)))
    });
    expect(answer).toMatchObject({ state: 'rated', region: { id: 'IT-36-UD-02' }, allClear: 'rated', bulletin: { levels: [{ level: 4 }] } });
    expect(answer.next).toBeUndefined();
  });
});

describe('the line on the next bulletin', () => {
  const { today, next } = ITALIAN_DAY;

  it('names the region and the service that have no level in it when they are not those shown', () => {
    // At the Tonale Pass: Trentino's bulletin runs on, and Lombardy's next file does not name the region.
    const place = { latitude: 46.258, longitude: 10.58 };
    const runsOn = { startTime: '2026-12-28T16:00:00Z', endTime: '2026-12-29T16:00:00Z' };
    const { regions } = avalanchePlaceAt(place.latitude, place.longitude, 'it')!;
    expect([...new Set(regions.map(({ service }) => service.id))].sort()).toEqual(['IT-25', 'IT-32-TN']);
    const trentino = regions.filter(({ service }) => service.id === 'IT-32-TN').map(({ id }) => row(id, 'high', runsOn));
    const { section } = parts(answerInItaly(place, {
      'IT-25': withNext('IT-25', recordedCaaml('lombardyDecember28'), file(row('IT-25-VA-01', 'low', next))),
      'IT-32-TN': readOf('IT-32-TN', file(...trentino))
    }));
    expect(section).toMatch(/\*The next bulletin is out, but no level for [^*]+ \(Lombardy\), at the edge of which this place also is, could be read from it\./);
    expect(section).not.toContain('no level for this region');
  });

  it('gives all levels of a second bulletin', () => {
    const both = file(row(LECCO_ID, 'considerable', next), { ...row(LECCO_ID, 'low', next), dangerRatings: [
      { ...rating('moderate'), elevation: { lowerBound: '1600' } }, { ...rating('low'), elevation: { upperBound: '1600' } }] });
    const { section } = parts(answerInItaly(LECCO, { 'IT-25': withNext('IT-25', file(row(LECCO_ID, 'low', today)), both) }));
    expect(section).toContain('3 Considerable. Its texts are not shown here. The file has a second bulletin for this region, with other levels: ' +
      '2 Moderate above 1,600 m, 1 Low below 1,600 m. The more cautious one is given.\n');
  });
});
