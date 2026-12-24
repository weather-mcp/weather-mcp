/**
 * Whether NWS marks a message as not real (plan-nws-test-messages D1 to D3), and the words for it.
 *
 * Both rules err towards "real": only the four exact CAP words count, and a VTEC text that is not made
 * only of whole test codes (`/T.…/`) and hydrologic codes beats the status. The fixture holds two records from api.weather.gov, trimmed: the test
 * Tsunami Warning of 2026-12-17 and the Montgomery County monitoring message of 2026-12-24.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { CAP_TEST_WORDS, capTestWord } from '../../src/utils/capTestWord.js';
import {
  nwsOnlyTestsLine,
  nwsTestCountClause,
  nwsTestStatus,
  nwsTestStatusLabel,
  type NwsTestStatus,
} from '../../src/utils/nwsTestStatus.js';

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/nws-alerts-test-status.json', import.meta.url), 'utf8')
) as { features: Array<{ properties: Record<string, unknown> }> };

const NOT_A_WORD: Array<[string, unknown]> = [
  ['Actual', 'Actual'],
  ['undefined', undefined],
  ['null', null],
  ['an empty text', ''],
  ['a blank text', ' '],
  ['test', 'test'],
  ['TEST', 'TEST'],
  ['a padded word', ' Test'],
  ['a damaged Actual', 'Actu\uFFFDl'],
  ['a damaged Test', 'Te\uFFFDt'],
  ['an unknown word', 'Practice'],
  ['a list', ['Test']],
  ['an object', {}],
  ['zero', 0],
  ['constructor', 'constructor'],
  ['__proto__', '__proto__'],
];

describe('capTestWord', () => {
  it('returns each of the four words', () => {
    expect(CAP_TEST_WORDS).toEqual(['Test', 'Exercise', 'System', 'Draft']);
    expect(CAP_TEST_WORDS.map((word) => capTestWord(word))).toEqual(['Test', 'Exercise', 'System', 'Draft']);
  });

  it.each(NOT_A_WORD)('returns undefined for %s', (_name, status) => {
    expect(capTestWord(status)).toBeUndefined();
  });
});

describe('nwsTestStatus', () => {
  it.each(['Test', 'Exercise', 'System', 'Draft'])('returns %s for that status', (status) => {
    expect(nwsTestStatus({ status })).toBe(status);
  });

  it.each(NOT_A_WORD)('returns undefined for %s', (_name, status) => {
    expect(nwsTestStatus({ status })).toBeUndefined();
  });

  it.each([
    ['no status', {}],
    ['undefined', undefined],
    ['null', null],
    ['a text', 'Test'],
    ['a list', [{ status: 'Test' }]],
    ['an inherited status', Object.create({ status: 'Test' }) as unknown],
  ])('returns undefined for properties with %s, and does not throw', (_name, properties) => {
    expect(nwsTestStatus(properties)).toBeUndefined();
  });

  it.each([
    ['an operational code', ['/O.NEW.KGRR.TO.W.0001.261224T0000Z-261224T0100Z/']],
    ['an operational code after a test code', ['/T.NEW.PAAQ.TS.W.9023/', '/O.NEW.PAAQ.TS.W.0001/']],
    ['an operational code after a value that is no text', [null, '/O.NEW.PAAQ.TS.W.0001/']],
    ['a bare operational text', '/O.NEW.PAAQ.TS.W.0001/'],
    ['an operational code after white space', [' /O.NEW.PAAQ.TS.W.0001/']],
    ['an experimental code', ['/E.NEW.PAAQ.TS.W.0001/']],
    ['an experimental code in an operational product', ['/X.NEW.PAAQ.TS.W.0001/']],
    ['a code of an unknown class', ['/Q.NEW.PAAQ.TS.W.0001/']],
    ['a code that does not start the text', ['see /O.NEW']],
    ['a small operational letter', ['/o.NEW.PAAQ.TS.W.0001/']],
    ['a small experimental letter', ['/x.NEW.PAAQ.TS.W.0001/']],
    ['a small test letter', ['/t.NEW.PAAQ.TS.W.0001/']],
    ['a test and an operational code in one text', ['/T.NEW.PAAQ.TS.W.9023/O.NEW.PAAQ.TS.W.0001/']],
    ['a test and a small operational letter in one text', ['/T.NEW.PAAQ.TS.W.9023/o.NEW.PAAQ.TS.W.0001/']],
    ['a damaged operational code', ['/O NEW.PAAQ.TS.W.0001/']],
    ['a code without its start', ['NEW.KGRR.TO.W.0001']],
    ['a hydrologic code with an operational one behind it', ['/00000.0.ER.000000T0000Z.OO/O.NEW.KGRR.FL.W.0001/']],
    ['a clean test code beside a damaged entry', ['/T.NEW.PAAQ.TS.W.9023/', '/O\uFFFDNEW.PAAQ.TS.W.0001/']],
    ['a clean test code and a damaged operational one behind it', ['/T.NEW.PAAQ.TS.W.9023/O NEW.PAAQ.TS.W.0001/']],
    ['a clean test code, a space and a code without its slash', ['/T.NEW.PAAQ.TS.W.9023/ O.NEW.PAAQ.TS.W.0001/']],
    ['a test code that a code without its slash cuts short', ['/T.NEW.PAAQ.TS.W.9023 O.NEW.PAAQ.TS.W.0001/']],
    ['a test code with nothing after its class', ['/T./']],
    ['a test code without its end', ['/T.NEW.PAAQ.TS.W.9023']],
    ['words behind a clean test code', ['/T.NEW.PAAQ.TS.W.9023/ and more']],
    ['a hydrologic code of six characters', ['/ABCDEF.1.ER/']],
    ['a hydrologic code of four characters', ['/ABCD.1.ER/']],
  ])('a VTEC with %s makes the message real', (_name, VTEC) => {
    for (const status of ['Test', 'Exercise', 'System', 'Draft']) {
      expect(nwsTestStatus({ status, parameters: { VTEC } })).toBeUndefined();
    }
  });

  it.each([
    ['a test code', { VTEC: ['/T.NEW.PAAQ.TS.W.9023.261217T1730Z-261217T1830Z/'] }],
    ['a bare test text', { VTEC: '/T.NEW.PAAQ.TS.W.9023/' }],
    ['an empty list', { VTEC: [] }],
    ['a number', { VTEC: 5 }],
    ['null', { VTEC: null }],
    ['a list with no text', { VTEC: [null, 5] }],
    ['an empty text', { VTEC: [''] }],
    ['a test code with its hydrologic code', { VTEC: ['/T.NEW.KGRR.FL.W.0001/', '/00000.0.ER.000000T0000Z.000000T0000Z.000000T0000Z.OO/'] }],
    ['a test code with a gauge code', { VTEC: ['/T.NEW.KGRR.FL.W.0001/', '/GRRM4.1.ER.000000T0000Z.000000T0000Z.000000T0000Z.NO/'] }],
    ['a test code with space around it', { VTEC: [' /T.NEW.PAAQ.TS.W.9023/\n'] }],
    ['a test and a hydrologic code in one text', { VTEC: ['/T.NEW.KGRR.FL.W.0001/\n/00000.0.ER.000000T0000Z.000000T0000Z.000000T0000Z.OO/'] }],
    ['a blank text beside a test code', { VTEC: ['  ', '/T.NEW.PAAQ.TS.W.9023/'] }],
    ['no VTEC', { AWIPSidentifier: ['TSUWCA'] }],
    ['no parameters', undefined],
    ['parameters that are null', null],
    ['parameters that are a text', '/O.NEW'],
    ['parameters that are a list', ['/O.NEW']],
  ])('keeps the mark with %s', (_name, parameters) => {
    expect(nwsTestStatus({ status: 'Test', parameters })).toBe('Test');
  });

  it('reads a very long text without a throw', () => {
    const parameters = (tail: string) => ({ VTEC: [`${'/T.NEW.PAAQ.TS.W.9023/ '.repeat(50_000)}${' '.repeat(500_000)}${tail}`] });
    expect(nwsTestStatus({ status: 'Test', parameters: parameters('') })).toBe('Test');
    expect(nwsTestStatus({ status: 'Test', parameters: parameters('x') })).toBeUndefined();
  });

  it('marks both real records, and the tsunami record keeps the values that pass the banner gate', () => {
    expect(fixture.features.map((f) => nwsTestStatus(f.properties))).toEqual(['Test', 'Test']);
    expect(fixture.features.map((f) => f.properties.event)).toEqual(['Tsunami Warning', 'Test Message']);
    expect(fixture.features[0].properties).toMatchObject({
      severity: 'Extreme',
      urgency: 'Immediate',
      certainty: 'Likely',
      response: 'Avoid',
    });
  });
});

describe('the words for a marked message', () => {
  it.each<[NwsTestStatus, string]>([
    ['Test', 'TEST'],
    ['Exercise', 'EXERCISE'],
    ['System', 'SYSTEM MESSAGE'],
    ['Draft', 'DRAFT'],
  ])('%s is headed %s', (status, label) => {
    expect(nwsTestStatusLabel(status)).toBe(label);
  });

  it('counts the marked messages after the real ones', () => {
    expect(nwsTestCountClause([])).toBe('');
    expect(nwsTestCountClause(['Test'])).toBe(', and 1 message marked Test that is not a real alert');
    expect(nwsTestCountClause(['Test', 'Test'])).toBe(', and 2 messages marked Test that are not real alerts');
    expect(nwsTestCountClause(Array<NwsTestStatus>(499).fill('Test'))).toBe(
      ', and 499 messages marked Test that are not real alerts'
    );
  });

  it('joins distinct statuses in a fixed order', () => {
    expect(nwsTestCountClause(['Exercise', 'Test', 'Exercise'])).toBe(
      ', and 3 messages marked Test or Exercise that are not real alerts'
    );
    expect(nwsTestCountClause(['System', 'Exercise', 'Test', 'System'])).toBe(
      ', and 4 messages marked Test, Exercise or System that are not real alerts'
    );
    expect(nwsTestCountClause(['Draft', 'System', 'Test', 'Exercise', 'Draft'])).toBe(
      ', and 5 messages marked Test, Exercise, System or Draft that are not real alerts'
    );
  });

  it('says that every message is marked, and that this is not an all-clear', () => {
    expect(nwsOnlyTestsLine(['Test'])).toBe(
      'ℹ️ **Every message that NWS sent for this location is marked Test (1 message).** *It is listed below. This is not an all-clear.*'
    );
    expect(nwsOnlyTestsLine(['Draft', 'Test', 'Draft'])).toBe(
      'ℹ️ **Every message that NWS sent for this location is marked Test or Draft (3 messages).** *They are listed below. This is not an all-clear.*'
    );
  });
});
