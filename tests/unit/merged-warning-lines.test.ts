/**
 * Rules on warnings that were built apart and meet at `detail: "summary"`: the line on the red and orange warnings beside
 * equal copies that count once, and the colours of a national feed beside a message marked as a test.
 */
import { expect, it, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import { alertsAnswer, madeWarning, summaryAnswer, warningList } from '../helpers/meteoAlarmAnswer.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

it.each([['at', ''], ['ch', ' for your point']])('equal copies are one warning in the line on the gravest ones too (%s)', async (country, where) => {
  const copy = (identifier: string, sent: string) => madeWarning({
    identifier, sent, colour: 'red', areaDesc: ['Innsbruck'], onset: '2027-01-01T11:30:00+01:00', outlineComplete: true,
    rings: [[[47, 8], [47, 9], [48, 9], [48, 8], [47, 8]]]
  });
  const list = warningList([copy('old', '2026-12-24T08:16:10+01:00'), copy('new', '2026-12-24T14:43:10+01:00')]);
  for (const text of [await alertsAnswer(country, list, { detail: 'summary' }), await summaryAnswer(country, list)]) {
    expect(text).toContain('**By colour:** Red: 1\n');
    expect(text).toContain(`*1 red warning${where}, in force or still to come. Area: Innsbruck. Onset: 2027-01-01 11:30 (+01:00). `);
  }
});

const cap = (identifier: string, over: Partial<NationalCapWarning>): NationalCapWarning => ({
  identifier, sender: 'x', sent: '2027-01-01T09:13:08+13:00', status: 'Actual', msgType: 'Alert', references: [], referenceIdentities: [],
  event: 'rain', severity: 'Moderate', onset: '2027-01-02T09:00:00+13:00', expires: '2099-01-03T00:00:00+13:00', areaDesc: ['Here'], polygons: [], countryCode: 'nz', ...over
});
const summaryOf = async (country: string, point: { latitude: number; longitude: number }, answer: Partial<NationalCapResult>): Promise<string> =>
  (await handleGetAlerts(
    { ...point, detail: 'summary' }, {} as never, { get: () => undefined } as never, {} as never, undefined, undefined, nominatimAnswering(country), undefined,
    { getWarnings: vi.fn(async () => ({ warnings: [], unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false, ...answer })) } as never
  )).content[0].text;
const WELLINGTON = { latitude: -41.2866, longitude: 174.7756 };
const ring: Array<[number, number]> = [[-42, 174], [-42, 176], [-40, 176], [-40, 174], [-42, 174]];

it('New Zealand: a red test is named once and is in no count and no line of the real warnings', async () => {
  const real = cap('real', { headline: 'Heavy Rain Warning - Orange', colour: 'Orange', polygons: [ring] });
  const testMessages = [cap('t', { status: 'Test', headline: 'Strong Wind Warning - Red', colour: 'Red', severity: 'Severe', polygons: [ring] })];
  const before = await summaryOf('nz', WELLINGTON, { warnings: [real] });
  const text = await summaryOf('nz', WELLINGTON, { warnings: [real], testMessages });
  expect(text).toContain('**By colour:** Orange: 1\n');
  expect(text).toContain('- Orange: Heavy Rain Warning - Orange — **Onset:** ');
  expect(text.match(/Strong Wind Warning - Red/g)).toHaveLength(1);
  expect(text.replace(/⚠️ \*1 message in the .*\n\n/, '')).toBe(before);
  const alone = await summaryOf('nz', WELLINGTON, { testMessages });
  expect(alone).not.toMatch(/By colour|✅/);
});
