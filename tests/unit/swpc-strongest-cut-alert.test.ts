/**
 * The list of the last 24 hours shows the ten newest messages. A stronger alert behind them is named
 * in the line that counts the rest: a Kp 8 alert was cut, and the highest level to read was Kp 5.
 */

import { describe, it, expect } from 'vitest';
import { formatWatchesSection, parseSwpcAlerts, swpcInEffect } from '../../src/utils/swpcAlerts.js';

const NOW = Date.UTC(2026, 10, 30, 23, 0);

/** One message of 30 November; `hhmm` is the issue time. `lines` follow the headline. */
function message(code: string, serial: number, hhmm: string, headline: string, ...lines: string[]) {
  return {
    product_id: 'TEST',
    issue_datetime: '2026-11-30 00:00:00.000',
    message:
      `Space Weather Message Code: ${code}\r\nSerial Number: ${serial}\r\nIssue Time: 2026 Nov 30 ${hhmm} UTC\r\n\r\n` +
      [headline, ...lines].join('\n')
  };
}

const k = (level: string, serial: number, hhmm: string, ...lines: string[]) =>
  message(`ALTK0${level[0]}`, serial, hhmm, `ALERT: Geomagnetic K-index of ${level}`, ...lines);
const proton = (energy: string, pfu: string, serial: number, hhmm: string) =>
  message('ALTPX1', serial, hhmm, `ALERT: Proton Event ${energy} Integral Flux exceeded ${pfu}pfu`);
const flare = (size: string, serial: number, hhmm: string) =>
  message('SUMX01', serial, hhmm, `SUMMARY: X-ray Event exceeded ${size}`);

/** Ten newer messages, from 10:00Z on. */
const ten = (make: (serial: number, hhmm: string) => unknown = (s, t) => k('5', s, t)): unknown[] =>
  Array.from({ length: 10 }, (_, i) => make(100 + i, `${10 + i}00`));

function rows(...entries: unknown[]): string[] {
  const text = formatWatchesSection({ ok: true, value: swpcInEffect(parseSwpcAlerts(entries), NOW) });
  return text.split('last 24 hours\n\n')[1].split('\n');
}

const last = (...entries: unknown[]): string | undefined => {
  const list = rows(...entries);
  expect(list).toHaveLength(11);
  return list[10];
};

describe('the strongest alert behind the ten newest', () => {
  it('is named with its time', () => {
    const list = [
      ...ten(),
      k('5', 3, '0540'),
      proton('10MeV', '1000', 2, '0430'),
      k('8, 9-', 1, '0410', 'Threshold Reached: 2026 Nov 30 0410 UTC')
    ];
    expect(last(...list)).toBe(
      '- and 3 more, among them: ALERT: Geomagnetic K-index of 8, 9- (threshold reached 2026-11-30 04:10Z); ' +
        'ALERT: Proton Event 10MeV Integral Flux exceeded 1000pfu (issued 2026-11-30 04:30Z)'
    );
  });

  it('names the highest of several, and the newest of equals', () => {
    expect(last(...ten(), k('6', 3, '0600'), k('7', 2, '0500'), k('7', 1, '0400'))).toBe(
      '- and 3 more, among them: ALERT: Geomagnetic K-index of 7 (issued 2026-11-30 05:00Z)'
    );
  });

  it.each([
    ['equal', '5'],
    ['weaker', '4']
  ])('is not named when it is %s to a listed one', (_name, level) => {
    expect(last(...ten(), k(level, 1, '0400'))).toBe('- and 1 more');
  });

  it('compares proton events of one energy, with a comma in the number', () => {
    const newer = ten((s, t) => proton('10MeV', '100', s, t));
    expect(last(...newer, proton('10MeV', '10,000', 1, '0400'))).toBe(
      '- and 1 more: ALERT: Proton Event 10MeV Integral Flux exceeded 10,000pfu (issued 2026-11-30 04:00Z)'
    );
    expect(last(...newer, proton('10MeV', '10', 1, '0400'))).toBe('- and 1 more');
    expect(last(...ten((s, t) => proton('10MeV', '1,000', s, t)), proton('10MeV', '100', 1, '0400'))).toBe('- and 1 more');
    expect(last(...newer, proton('100MeV', '1', 1, '0400'))).toContain('100MeV Integral Flux exceeded 1pfu');
  });

  it('compares flares by class and size', () => {
    const newer = ten((s, t) => flare('M5', s, t));
    expect(last(...newer, flare('X1', 1, '0400'))).toBe(
      '- and 1 more: SUMMARY: X-ray Event exceeded X1 (issued 2026-11-30 04:00Z)'
    );
    expect(last(...ten((s, t) => flare('X1', s, t)), flare('M5', 1, '0400'))).toBe('- and 1 more');
    expect(last(...ten(), message('ALTXMF', 1, '0400', 'ALERT: X-Ray Flux exceeded M5'))).toContain('more: ALERT: X-Ray Flux');
  });

  it('does not name a cancelled alert, nor its cancellation', () => {
    const cancel = message('ALTK08', 2, '0500', 'CANCEL ALERT: Geomagnetic K-index of 8', 'Cancel Serial Number: 1');
    expect(last(...ten(), cancel, k('8', 1, '0400'))).toBe('- and 1 more');
  });

  it('a listed cancellation of a stronger alert does not hide the one that stands', () => {
    const cancel = message('ALTK08', 200, '2200', 'CANCEL ALERT: Geomagnetic K-index of 8', 'Cancel Serial Number: 1');
    expect(last(cancel, ...ten().slice(1), k('7', 2, '0500'), k('8', 1, '0400'))).toBe(
      '- and 1 more: ALERT: Geomagnetic K-index of 7 (issued 2026-11-30 05:00Z)'
    );
  });

  it.each([
    ['no serial number', []],
    ['an unreadable serial number', ['Cancel Serial Number: soon']]
  ])('a CANCEL with %s is never ranked, listed or cut', (_name, lines) => {
    const cancel = (hhmm: string) =>
      message('ALTK08', 200, hhmm, 'CANCEL ALERT: Geomagnetic K-index of 8', ...lines);
    const k7 = 'ALERT: Geomagnetic K-index of 7 (issued 2026-11-30 05:00Z)';
    expect(last(...ten(), cancel('0900'), k('7', 2, '0500'))).toBe(`- and 2 more, among them: ${k7}`);
    expect(last(cancel('2200'), ...ten(), k('7', 2, '0500'))).toBe(`- and 2 more, among them: ${k7}`);
  });

  it.each([
    'CANCELLED ALERT: Geomagnetic K-index of 8',
    'ALERT CANCELLED: Geomagnetic K-index of 8',
    'ALERT: CANCEL Geomagnetic K-index of 8',
    'TEST ALERT: Geomagnetic K-index of 8',
    'WARNING: Geomagnetic K-index of 8 expected',
    'CANCEL SUMMARY: Proton Event 10MeV Integral Flux exceeded 1000pfu',
    'CANCEL SUMMARY: X-ray Event exceeded X10'
  ])('a headline that reports no event is not ranked: %s', headline => {
    expect(last(...ten(), message('ALTK08', 1, '0400', headline))).toBe('- and 1 more');
  });

  describe('the measured peak of a summary', () => {
    const xray = (threshold: string, measured: string, serial: number, hhmm: string) =>
      message('SUMX01', serial, hhmm, `SUMMARY: X-ray Event exceeded ${threshold}`, `X-ray Class: ${measured}`);
    const flux = (measured: string, serial: number, hhmm: string) =>
      message('SUMPX1', serial, hhmm, 'SUMMARY: Proton Event 10MeV Integral Flux exceeded 10pfu', `Maximum 10MeV Flux: ${measured}`);
    const nine = ten().slice(1);

    it('decides between two that passed the same threshold, in both orders', () => {
      expect(last(...nine, xray('X1', 'X1.2', 2, '0900'), xray('X1', 'X9.0', 1, '0100'))).toBe(
        '- and 1 more: SUMMARY: X-ray Event exceeded X1, measured X9.0 (issued 2026-11-30 01:00Z)'
      );
      expect(last(...nine, xray('X1', 'X9.0', 2, '0900'), xray('X1', 'X1.2', 1, '0100'))).toBe('- and 1 more');
      expect(last(...nine, flux('12 pfu', 2, '0900'), flux('1,097 pfu', 1, '0100'))).toBe(
        '- and 1 more: SUMMARY: Proton Event 10MeV Integral Flux exceeded 10pfu, measured 1,097 pfu (issued 2026-11-30 01:00Z)'
      );
      expect(last(...nine, flux('97 pfu', 2, '0900'), flux('12 pfu', 1, '0100'))).toBe('- and 1 more');
    });

    it('is not printed in the list itself', () => {
      expect(rows(xray('X1', 'X9.0', 2, '0900'))[0]).toBe('- 2026-11-30 09:00Z: SUMMARY: X-ray Event exceeded X1');
    });

    it.each(['', 'soon', 'X', 'X9.0 (estimated)', 'M2.0'])('the threshold decides when the class is "%s"', measured => {
      expect(last(...nine, flare('M5', 2, '0900'), xray('X1', measured, 1, '0100'))).toBe(
        '- and 1 more: SUMMARY: X-ray Event exceeded X1 (issued 2026-11-30 01:00Z)'
      );
      expect(last(...nine, flare('X1', 2, '0900'), xray('X1', measured, 1, '0100'))).toBe('- and 1 more');
    });

    it('the flux of another energy does not count', () => {
      const other = message('SUMPX1', 1, '0100', 'SUMMARY: Proton Event 10MeV Integral Flux exceeded 10pfu', 'Maximum 100MeV Flux: 97 pfu');
      expect(last(...nine, flux('12 pfu', 2, '0900'), other)).toBe('- and 1 more');
    });
  });

  it.each(['10,00', '1,0000', ',', '1,', ',100', '1.000.000'])('a flux of "%s" is no number: not ranked, still listed', value => {
    const damaged = (serial: number, hhmm: string) => proton('10MeV', value, serial, hhmm);
    const list = rows(...ten().slice(1), damaged(2, '0900'), proton('10MeV', '100', 1, '0100'));
    expect(list[9]).toContain(`exceeded ${value}pfu`);
    expect(list[10]).toContain('- and 1 more: ALERT: Proton Event 10MeV Integral Flux exceeded 100pfu');
    expect(last(...ten(), damaged(1, '0100'))).toBe('- and 1 more');
  });

  it('ranks a continued alert', () => {
    const headline = 'CONTINUED ALERT: Proton Event 10MeV Integral Flux exceeded 100pfu';
    expect(last(...ten(), message('ALTPX2', 1, '0400', headline))).toContain(`- and 1 more: ${headline}`);
  });

  it.each([
    ['X1.1', 'X1.9'],
    ['M5', 'M5.5'],
    ['M9.9', 'X1']
  ])('compares the whole number of a flare: %s and %s', (small, large) => {
    const all = (size: string): unknown[] => ten((s, t) => flare(size, s, t));
    expect(last(...all(small), flare(large, 1, '0400'))).toContain(`exceeded ${large} (issued`);
    expect(last(...all(large), flare(small, 1, '0400'))).toBe('- and 1 more');
  });

  it('does not name other messages', () => {
    expect(last(...ten(), message('ALTTP2', 1, '0400', 'ALERT: Type II Radio Emission'))).toBe('- and 1 more');
  });
});
