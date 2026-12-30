import { describe, it, expect } from 'vitest';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { countOtherCapBlocks, filterActiveCapWarnings, flattenCapAlert, parseCapDocument } from '../../src/utils/capParse.js';

/**
 * India and Colombia publish one warning in two languages, and only the English block is shown. When the other block
 * ends later, the warning has no certain end: after the English end it counts as not loaded, so there is no all-clear.
 */
const block = (language: string, expires: string): string =>
  `<info><language>${language}</language><category>Met</category><event>Rain</event><urgency>Expected</urgency>` +
  `<severity>Severe</severity><certainty>Likely</certainty><expires>${expires}</expires><headline>Rain ${language}</headline>` +
  '<area><areaDesc>Somewhere</areaDesc><polygon>0,70 0,80 10,80 10,70 0,70</polygon></area></info>';

const document = (languages: readonly [string, string], ends: readonly [string, string]): string =>
  '<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>a-1</identifier><sender>s</sender>' +
  '<sent>2026-12-29T06:00:00+00:00</sent><status>Actual</status><msgType>Alert</msgType><scope>Public</scope>' +
  languages.map((language, i) => block(language, ends[i])).join('') + '</alert>';

const NOON = '2026-12-29T12:00:00+00:00';
const EVENING = '2026-12-29T18:00:00+00:00';
const BEFORE_NOON = new Date('2026-12-29T11:59:00Z');
const AFTER_NOON = new Date('2026-12-29T12:01:00Z');

describe.each([
  ['in', ['en-IN', 'hi']],
  ['co', ['en-CO', 'es-CO']]
] as const)('the %s feed: a block in another language that ends later', (country, languages) => {
  const read = (ends: readonly [string, string], now: Date): { active: number; notLoaded: number } => {
    const warning = flattenCapAlert(parseCapDocument(document(languages, ends)), NATIONAL_CAP_FEEDS[country], country);
    if (warning === undefined) throw new Error('the document gives no warning');
    return { active: filterActiveCapWarnings([warning], now).length, notLoaded: countOtherCapBlocks([warning], now) };
  };

  it('counts as not loaded once the English one has ended', () => {
    expect(read([NOON, EVENING], BEFORE_NOON)).toEqual({ active: 1, notLoaded: 0 });
    expect(read([NOON, EVENING], AFTER_NOON)).toEqual({ active: 0, notLoaded: 1 });
  });

  it('counts as not loaded when its end cannot be read', () => {
    expect(read([NOON, 'later'], AFTER_NOON)).toEqual({ active: 0, notLoaded: 1 });
  });

  it('changes nothing when both end at one time or the English one ends last', () => {
    expect(read([NOON, NOON], AFTER_NOON)).toEqual({ active: 0, notLoaded: 0 });
    expect(read([EVENING, NOON], AFTER_NOON)).toEqual({ active: 1, notLoaded: 0 });
  });
});
