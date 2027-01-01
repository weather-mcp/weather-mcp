/**
 * What MeteoAlarm's terms ask of each answer made from its warnings: the link and the disclaimer, the name of
 * the national service, and the time of issue, at every detail level.
 */

import { describe, expect, it } from 'vitest';
import { COUNTRY_FEEDS } from '../../src/services/meteoalarm.js';
import { alertsAnswer as fullAnswer, madeWarning, summaryAnswer as fullSummary, warningList } from '../helpers/meteoAlarmAnswer.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

const alertsAnswer = async (...args: Parameters<typeof fullAnswer>): Promise<string> => withoutHazardCounts(await fullAnswer(...args));
const summaryAnswer = async (...args: Parameters<typeof fullSummary>): Promise<string> => withoutHazardCounts(await fullSummary(...args));

const DETAILS = ['summary', 'standard', 'full'];
const NOTICE =
  '*MeteoAlarm: https://www.meteoalarm.org — "Time delays between this website and the www.meteoalarm.org website are ' +
  'possible. For the most up-to-date awareness information as published by the participating National Meteorological and ' +
  'Hydrological Services, please refer to www.meteoalarm.org."*\n';
const FLOOD_FOOTER =
  '*Flood warnings: Environment Agency, Open Government Licence v3.0; this uses Environment Agency flood and river level data from the real-time data API (Beta)*\n';

describe('the link and the disclaimer', () => {
  it.each(Object.keys(COUNTRY_FEEDS))('%s: once, as the last line, at each detail level', async country => {
    for (const detail of DETAILS) {
      for (const list of [warningList([]), warningList([madeWarning()])]) {
        const text = await alertsAnswer(country, list, { detail });
        expect(text.endsWith(`Alerts shown unmodified as issued; times as published.*\n${NOTICE}`)).toBe(true);
        expect(text.split('Time delays between')).toHaveLength(2);
      }
    }
  });

  it('gb: before the line of the flood warnings', async () => {
    const floods = { getFloodWarnings: async () => ({ items: [], unreadable: 0 }) };
    const text = await alertsAnswer('gb', warningList([]), { floods });
    expect(text.endsWith(`times as published.*\n${NOTICE}${FLOOD_FOOTER}`)).toBe(true);
  });
});

describe('the national service', () => {
  it.each([
    [
      'ba',
      'Hydrometeorological Institute of Federation of Bosnia and Herzegovina and Republic Hydrometeorological Service of the Republic of Srpska'
    ],
    ['bg', 'NIMH'],
    ['ee', 'Estonian Environment Agency'],
    ['hu', 'Hungarian Meteorological Service'],
    ['it', 'Italian Air Force National Meteorological Service'],
    ['lv', 'Latvian Environment, Geology and Meteorology Centre'],
    ['lt', 'Lithuanian Hydrometeorological Service under the Ministry of Environment'],
    ['md', 'Autoritatea de Meteorologie și Monitoring de Mediu'],
    ['me', 'Zavod za hidrometeorologiju i seizmologiju'],
    ['rs', 'RHMS Serbia'],
    ['ua', 'Ukrainian Hydrometeorological Center']
  ])('%s: %s', async (country, service) => {
    expect(await alertsAnswer(country, warningList([]))).toContain(
      `*Data source: EUMETNET – MeteoAlarm (national warnings: ${service}). Alerts shown unmodified as issued;`
    );
  });

  it('Cyprus has no name: the general words', async () => {
    const text = await alertsAnswer('cy', warningList([madeWarning({ colour: 'green' })]));
    expect(text).toContain(
      "*1 entry not listed: the national weather service marks it as no warning (green on MeteoAlarm's scale) or as over.*\n\n---\n" +
        '*Data source: EUMETNET – MeteoAlarm. Alerts shown unmodified as issued; times as published.*\n'
    );
  });
});

describe('the times of issue at detail="summary"', () => {
  const answer = (...sent: Array<string | undefined>): Promise<string> =>
    alertsAnswer('at', warningList(sent.map((time, i) => madeWarning({ identifier: `made.${i}`, sent: time, areaDesc: [`Valley ${i}`] }))), {
      detail: 'summary'
    });

  it.each<[string, Array<string | undefined>, string]>([
    ['one time', ['2026-12-24T08:16:10+01:00'], '2026-12-24 08:16 (+01:00)'],
    [
      'two times, the later one first',
      ['2026-12-25T07:55:00+01:00', '2026-12-23T16:58:00+01:00'],
      '2026-12-23 16:58 (+01:00) to 2026-12-25 07:55 (+01:00)'
    ],
    [
      'two zones: the earlier moment first, not the earlier text',
      ['2026-12-24T09:00:00+02:00', '2026-12-24T08:00:00+00:00'],
      '2026-12-24 09:00 (+02:00) to 2026-12-24 08:00 (+00:00)'
    ],
    ['the same minute twice', ['2026-12-24T08:16:10+01:00', '2026-12-24T08:16:50+01:00'], '2026-12-24 08:16 (+01:00)'],
    [
      'an unreadable time, one without a zone and a good one',
      ['soon', '2026-12-20T08:16:10', '2026-12-24T08:16:10+01:00'],
      '2026-12-24 08:16 (+01:00)'
    ],
    ['no readable time', ['soon', undefined], 'not stated']
  ])('%s', async (_label, sent, times) => {
    expect(await answer(...sent)).toContain(
      `**By severity:** Moderate: ${sent.length}\n**By colour:** Yellow: ${sent.length}\n**Issued:** ${times}\n\n*Counts only at`
    );
  });

  it('counts only the listed warnings', async () => {
    const list = warningList([
      madeWarning(),
      madeWarning({ identifier: 'green', colour: 'green', sent: '2026-12-01T08:00:00+01:00' })
    ]);
    expect(await alertsAnswer('ch', list, { detail: 'summary' })).toContain('**Issued:** 2026-12-24 08:16 (+01:00)\n\n');
  });

  it('stands after the severities when no warning has a colour, and nowhere without a warning', async () => {
    const list = warningList([madeWarning({ colour: undefined })]);
    expect(await alertsAnswer('at', list, { detail: 'summary' })).toContain(
      '**By severity:** Moderate: 1\n**Issued:** 2026-12-24 08:16 (+01:00)\n\n*Counts only'
    );
    expect(await alertsAnswer('at', warningList([]), { detail: 'summary' })).not.toContain('**Issued:**');
  });

  it('is in get_weather_summary, whose default is these counts', async () => {
    const text = await summaryAnswer('at', warningList([madeWarning()]));
    expect(text).toContain('**By colour:** Yellow: 1\n**Issued:** 2026-12-24 08:16 (+01:00)\n\n*Counts only');
    expect(text).toContain(NOTICE.trim());
  });

  it('is not at the other levels, where each warning has its own', async () => {
    for (const detail of ['standard', 'full']) {
      const list = warningList([madeWarning(), madeWarning({ identifier: 'made.2', sent: '2026-12-25T08:16:10+01:00', areaDesc: ['Hills'] })]);
      const text = await alertsAnswer('ch', list, { detail });
      expect(text.match(/\*\*Issued:\*\*/g)).toHaveLength(2);
      expect(text).not.toContain(' to 2026-12-25');
    }
  });
});
