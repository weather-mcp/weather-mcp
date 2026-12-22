/**
 * The rip current risk read from an NWS surf zone forecast (`src/utils/surfZoneForecast.ts`).
 *
 * The fixtures are whole texts captured on 2026-12-21, trailing spaces included. Every expected word
 * was typed by hand from the text, never taken from the parser (G36). The clock is an argument, set
 * beside each issue time (G67). Limits stand as literals, and one row pins each constant (G160).
 */

import { readFileSync } from 'node:fs';
import { DateTime } from 'luxon';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as surf from '../../src/utils/surfZoneForecast.js';
import { formatRipCurrentBlock, publicZoneOf, selectRipCurrentRisk } from '../../src/utils/surfZoneForecast.js';
import { logger } from '../../src/utils/logger.js';

interface Product {
  issuanceTime: string;
  productText: string;
}

const MINUTE = 60_000;
const HOUR = 3_600_000;

const NEW_YORK = 'America/New_York';
const CHICAGO = 'America/Chicago';
const LOS_ANGELES = 'America/Los_Angeles';
const PUERTO_RICO = 'America/Puerto_Rico';
const GUAM = 'Pacific/Guam';

function fixture(name: string): Product {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/nws-surf-zone/${name}.json`, import.meta.url), 'utf8')
  ) as Product;
}

/** The printed words of a zone, or `null`. `now` defaults to five minutes after the issue. */
function words(product: Product, zone: string, timeZone: string, now?: string | number): string | null {
  const nowMs =
    now === undefined
      ? Date.parse(product.issuanceTime) + 5 * MINUTE
      : typeof now === 'number' ? now : Date.parse(now);
  const risk = selectRipCurrentRisk(product, zone, timeZone, nowMs);
  if (risk === null) return null;
  const line =
    /^(?:\*\*NWS headline when issued:\*\* .+\n\n)?\*\*Rip current risk \(NWS [^)]+, ([A-Z]{2}Z\d{3})\):\*\* (.+)\n\n\*Issued /.exec(
      formatRipCurrentBlock(risk, 'XXX')
    );
  if (!line || line[1] !== zone) throw new Error('unexpected block');
  return line[2];
}

/** The printed headline above the words of a zone, or `null`. The zone must have words. */
function headlineOf(product: Product, zone: string, timeZone: string): string | null {
  const risk = selectRipCurrentRisk(product, zone, timeZone, Date.parse(product.issuanceTime) + 5 * MINUTE);
  const block = formatRipCurrentBlock(risk!, 'XXX');
  if (block.startsWith('**Rip current risk (NWS ')) return null;
  const line = /^\*\*NWS headline when issued:\*\* (.+)\n\n\*\*Rip current risk \(NWS /.exec(block);
  if (!line) throw new Error('unexpected block');
  return line[1];
}

/** A Miami text issued on Monday 21 December 2026 at 03:11 EST, around the given day lines. */
function product(body: string | string[], zoneLine = 'FLZ173-212200-', issuanceTime = '2026-12-21T08:11:00+00:00'): Product {
  const lines = typeof body === 'string' ? body : body.join('\n');
  return {
    issuanceTime,
    productText: `\n000\nFZUS52 KMFL 210811\nSRFMFL\n\nSurf Zone Forecast\nNational Weather Service Miami FL\n311 AM EST Mon Dec 21 2026\n\n${segment(lines, zoneLine)}`
  };
}

function segment(lines: string, zoneLine = 'FLZ173-212200-'): string {
  return `${zoneLine}\nCoastal Miami-Dade-\n311 AM EST Mon Dec 21 2026\n\n${lines}\n\n$$\n`;
}

const MONDAY_LOW = '.TODAY...\nRip Current Risk*...........Low. \nSurf Height.................1 foot or less. \n';
const TUESDAY_HIGH = '.TUESDAY...\nRip Current Risk*...........High. \nSurf Height.................3 to 5 feet. \n';

/** Monday holds `lines` in place of its risk line; Tuesday is readable. */
function monday(...lines: string[]): string {
  return `.TODAY...\n${lines.join('\n')}\nSurf Height.................1 foot or less. \n\n${TUESDAY_HIGH}`;
}

const read = (body: string | string[]) => words(product(body), 'FLZ173', NEW_YORK);

describe('surf zone forecast: the captured texts', () => {
  /** fixture, time zone, zones of one segment, its words, its rip current headline if it has one */
  const rows: [string, string, string[], string, string?][] = [
    ['box', NEW_YORK, ['MAZ022'], 'Monday: East Coast High. Tuesday: East Coast High.'],
    ['box', NEW_YORK, ['MAZ024'], 'Monday: East Coast High, South Coast High. Tuesday: East Coast High, South Coast High.'],
    ['box', NEW_YORK, ['MAZ023'], 'Monday: Moderate. Tuesday: Moderate.'],
    ['box', NEW_YORK, ['MAZ020'], 'Monday: Moderate. Tuesday: Low.'],
    ['box', NEW_YORK, ['RIZ007'], 'Monday: Moderate. Tuesday: Low.'],
    ['box', NEW_YORK, ['RIZ006'], 'Monday: Moderate. Tuesday: Low.'],
    ['box', NEW_YORK, ['RIZ008'], 'Monday: Moderate. Tuesday: Low.'],
    ['box', NEW_YORK, ['MAZ019'], 'Monday: Moderate. Tuesday: Moderate.'],
    ['box', NEW_YORK, ['MAZ015', 'MAZ016'], 'Monday: Low. Tuesday: Low.'],
    ['box', NEW_YORK, ['MAZ007'], 'Monday: High. Tuesday: Moderate.'],
    [
      'bro', CHICAGO, ['TXZ451', 'TXZ454', 'TXZ455'],
      'Monday: Moderate. Monday night: Moderate. Tuesday: Moderate.',
      'THERE IS A MODERATE RISK OF RIP CURRENTS TODAY'
    ],
    ['crp', CHICAGO, ['TXZ442', 'TXZ443'], 'Monday: Low. Monday night: Low. Tuesday: Low.'],
    ['crp', CHICAGO, ['TXZ345', 'TXZ447'], 'Monday: Low. Monday night: Low. Tuesday: Low.'],
    [
      'gum', GUAM, ['GUZ001', 'MPZ001', 'MPZ002', 'MPZ003'],
      'Monday night: High. Tuesday: High. Tuesday night: High.',
      'HIGH RIP CURRENT RISK NOW IN EFFECT THROUGH THURSDAY AFTERNOON FOR NORTH AND EAST FACING REEFS'
    ],
    [
      'jax', NEW_YORK, ['FLZ124', 'FLZ125', 'FLZ138', 'FLZ233', 'FLZ333'],
      'Monday: Moderate. Tuesday: Moderate.',
      'A MODERATE RISK OF RIP CURRENTS IS IN EFFECT'
    ],
    [
      'jax', NEW_YORK, ['GAZ154', 'GAZ166'],
      'Monday: Moderate. Tuesday: Moderate.',
      'A MODERATE RISK OF RIP CURRENTS IS IN EFFECT'
    ],
    [
      'lox', LOS_ANGELES, ['CAZ362', 'CAZ364'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK'
    ],
    [
      'lox', LOS_ANGELES, ['CAZ354'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK'
    ],
    [
      'lox', LOS_ANGELES, ['CAZ349', 'CAZ350'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK'
    ],
    [
      'mfl', NEW_YORK, ['FLZ168'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT FROM 10 AM EST THIS MORNING THROUGH WEDNESDAY EVENING'
    ],
    [
      'mfl', NEW_YORK, ['FLZ172'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT FROM THIS EVENING THROUGH WEDNESDAY EVENING'
    ],
    [
      'mfl', NEW_YORK, ['FLZ173'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT FROM THIS EVENING THROUGH WEDNESDAY EVENING'
    ],
    ['mfl', NEW_YORK, ['FLZ069'], 'Monday: Low. Tuesday: Low.'],
    [
      'mlb', NEW_YORK, ['FLZ141', 'FLZ347', 'FLZ447'],
      'Monday: High. Tuesday: Moderate.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH LATE TONIGHT'
    ],
    [
      'mlb', NEW_YORK, ['FLZ154', 'FLZ647', 'FLZ747'],
      'Monday: High. Tuesday: Moderate.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH LATE TONIGHT'
    ],
    [
      'mlb', NEW_YORK, ['FLZ159', 'FLZ164'],
      'Monday: High. Tuesday: Moderate.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH LATE TONIGHT'
    ],
    [
      'mob', CHICAGO, ['ALZ265', 'ALZ266'],
      'Monday: Low. Monday night: Low. Tuesday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT FROM TUESDAY AFTERNOON THROUGH THURSDAY AFTERNOON'
    ],
    [
      'mob', CHICAGO, ['FLZ202', 'FLZ204', 'FLZ206'],
      'Monday: Low. Monday night: Low. Tuesday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT FROM TUESDAY AFTERNOON THROUGH THURSDAY AFTERNOON'
    ],
    [
      'sgx', LOS_ANGELES, ['CAZ552'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK'
    ],
    [
      'sgx', LOS_ANGELES, ['CAZ043'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK'
    ],
    [
      'sju', PUERTO_RICO, ['PRZ001'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH WEDNESDAY AFTERNOON'
    ],
    [
      'sju', PUERTO_RICO, ['PRZ002'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH WEDNESDAY AFTERNOON'
    ],
    [
      'sju', PUERTO_RICO, ['PRZ005'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH WEDNESDAY AFTERNOON'
    ],
    [
      'sju', PUERTO_RICO, ['PRZ008'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH WEDNESDAY AFTERNOON'
    ],
    [
      'sju', PUERTO_RICO, ['PRZ010'],
      'Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH WEDNESDAY AFTERNOON'
    ],
    ['sju', PUERTO_RICO, ['PRZ011'], 'Monday: Low. Tuesday: High.'],
    ['sju', PUERTO_RICO, ['PRZ007'], 'Monday: Low. Tuesday: Low.'],
    ['sju', PUERTO_RICO, ['PRZ003'], 'Monday: Low. Tuesday: Low.'],
    [
      'sju', PUERTO_RICO, ['PRZ012'],
      'Monday: Moderate. Tuesday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT FROM 6 PM AST THIS EVENING THROUGH WEDNESDAY AFTERNOON'
    ],
    ['sju', PUERTO_RICO, ['PRZ013'], 'Monday: Moderate. Tuesday: Moderate.'],
    [
      'sju', PUERTO_RICO, ['VIZ001'],
      'Monday: Low. Tuesday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT FROM 6 PM AST THIS EVENING THROUGH WEDNESDAY AFTERNOON'
    ],
    ['sju', PUERTO_RICO, ['VIZ002'], 'Monday: Moderate. Tuesday: Moderate.'],
    ['tae', CHICAGO, ['FLZ108'], 'Monday: Moderate. Tuesday: High.'],
    ['tae', CHICAGO, ['FLZ112'], 'Monday: Moderate. Tuesday: High.'],
    [
      'tae', NEW_YORK, ['FLZ114'],
      'Monday: W Facing Beaches Low, S Facing Beaches Low, State Park Beaches Low. ' +
        'Tuesday: W Facing Beaches Moderate, S Facing Beaches High, State Park Beaches High.'
    ],
    ['tae', NEW_YORK, ['FLZ115'], 'Monday: Moderate. Tuesday: High.'],
    ['tbw', NEW_YORK, ['FLZ139', 'FLZ142', 'FLZ148', 'FLZ149'], 'Monday: Low. Monday night: Low. Tuesday: Low.'],
    ['tbw', NEW_YORK, ['FLZ050', 'FLZ151', 'FLZ155', 'FLZ160'], 'Monday: Low. Monday night: Low. Tuesday: Low.'],
    ['tbw', NEW_YORK, ['FLZ162', 'FLZ165'], 'Monday: Low. Monday night: Low. Tuesday: Low.'],
    // Older issues, for the headings and the issue days that the newest ones do not have.
    [
      'sgx-afternoon', LOS_ANGELES, ['CAZ552'],
      'Sunday afternoon through Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK'
    ],
    [
      'sgx-afternoon', LOS_ANGELES, ['CAZ043'],
      'Sunday afternoon through Monday: High. Tuesday: High.',
      'HIGH RIP CURRENT RISK'
    ],
    [
      'lox-through', LOS_ANGELES, ['CAZ362', 'CAZ364'],
      'Through Sunday: High. Monday: High.',
      'HIGH RIP CURRENT RISK'
    ],
    [
      'lox-through', LOS_ANGELES, ['CAZ354'],
      'Through Sunday: High. Monday: High.',
      'HIGH RIP CURRENT RISK'
    ],
    [
      'lox-through', LOS_ANGELES, ['CAZ349', 'CAZ350'],
      'Through Sunday: High. Monday: High.',
      'HIGH RIP CURRENT RISK'
    ],
    // Friday 20:18 PST; the first word has no full stop.
    [
      'lox-no-full-stop', LOS_ANGELES, ['CAZ362', 'CAZ364'],
      'Friday afternoon through Saturday: High. Sunday: High.',
      'HIGH RIP CURRENT RISK'
    ],
    [
      'lox-no-full-stop', LOS_ANGELES, ['CAZ354'],
      'Friday afternoon through Saturday: High. Sunday: High.',
      'HIGH RIP CURRENT RISK'
    ],
    [
      'lox-no-full-stop', LOS_ANGELES, ['CAZ349', 'CAZ350'],
      'Friday afternoon through Saturday: High. Sunday: Moderate.',
      'HIGH RIP CURRENT RISK'
    ],
    // Sunday 17:00 EST: the second block is two days ahead.
    [
      'jax-evening', NEW_YORK, ['FLZ124', 'FLZ333'],
      'Monday: Moderate. Tuesday: Moderate.',
      'HIGH RIP CURRENT RISK IN EFFECT UNTIL 4 AM EST MONDAY'
    ],
    [
      'jax-evening', NEW_YORK, ['GAZ154', 'GAZ166'],
      'Monday: Moderate. Tuesday: Moderate.',
      'A MODERATE RISK OF RIP CURRENTS IS IN EFFECT'
    ],
    // 19:17Z on Sunday is 05:17 on Monday in Guam.
    [
      'gum-early', GUAM, ['GUZ001', 'MPZ001', 'MPZ002', 'MPZ003'],
      'Monday: High. Monday night: High. Tuesday: High.',
      'HIGH RISK OF RIP CURRENTS THROUGH LATE TUESDAY NIGHT ALONG NORTH AND EAST FACING REEFS'
    ],
    // 01:52Z on Saturday is 21:52 on Friday in San Juan.
    [
      'sju-late', PUERTO_RICO, ['PRZ001'],
      'Saturday: High. Sunday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH SUNDAY AFTERNOON'
    ],
    [
      'sju-late', PUERTO_RICO, ['PRZ002'],
      'Saturday: High. Sunday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH SUNDAY AFTERNOON'
    ],
    [
      'sju-late', PUERTO_RICO, ['PRZ005'],
      'Saturday: High. Sunday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH SUNDAY AFTERNOON'
    ],
    [
      'sju-late', PUERTO_RICO, ['PRZ008'],
      'Saturday: High. Sunday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH SUNDAY AFTERNOON'
    ],
    [
      'sju-late', PUERTO_RICO, ['PRZ010'],
      'Saturday: High. Sunday: Moderate.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH SATURDAY AFTERNOON'
    ],
    ['sju-late', PUERTO_RICO, ['PRZ011'], 'Saturday: Low. Sunday: Low.'],
    ['sju-late', PUERTO_RICO, ['PRZ007'], 'Saturday: Low. Sunday: Low.'],
    // A High in force when issued, over days that never say High.
    [
      'sju-evening-high', PUERTO_RICO, ['PRZ010'],
      'Sunday: Moderate. Monday: Low.',
      'HIGH RIP CURRENT RISK IN EFFECT UNTIL 6 PM AST THIS EVENING'
    ],
    [
      'sju-morning-high', PUERTO_RICO, ['PRZ012'],
      'Sunday: Moderate. Monday: Moderate.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH THIS AFTERNOON'
    ],
    [
      'sgx-low', LOS_ANGELES, ['CAZ552'],
      'Tuesday afternoon through Wednesday: Low. Thursday: Low.',
      'LOW RIP CURRENT RISK'
    ],
    [
      'sgx-low', LOS_ANGELES, ['CAZ043'],
      'Tuesday afternoon through Wednesday: Low. Thursday: Moderate.',
      'MODERATE RIP CURRENT RISK'
    ],
    ['sju-late', PUERTO_RICO, ['PRZ003'], 'Saturday: Moderate. Sunday: Moderate.'],
    [
      'sju-late', PUERTO_RICO, ['PRZ012'],
      'Saturday: High. Sunday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH SUNDAY AFTERNOON'
    ],
    [
      'sju-late', PUERTO_RICO, ['PRZ013'],
      'Saturday: High. Sunday: Moderate.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH SATURDAY AFTERNOON'
    ],
    [
      'sju-late', PUERTO_RICO, ['VIZ001'],
      'Saturday: High. Sunday: Moderate.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH SATURDAY AFTERNOON'
    ],
    [
      'sju-late', PUERTO_RICO, ['VIZ002'],
      'Saturday: High. Sunday: High.',
      'HIGH RIP CURRENT RISK IN EFFECT THROUGH SUNDAY AFTERNOON'
    ]
  ];

  it.each(rows)('%s (%s) %j', (name, timeZone, zones, expected, headline) => {
    for (const zone of zones) {
      expect(words(fixture(name), zone, timeZone)).toBe(expected);
      expect(headlineOf(fixture(name), zone, timeZone)).toBe(headline ?? null);
    }
  });

  /** Puts a risk line under each Tuesday heading, to prove that only the word was missing. */
  function withTuesdayRisk(source: Product): Product {
    return { ...source, productText: source.productText.replace(/^\.TUESDAY\.\.\.$/gm, '$&\nRip Current Risk......Low.') };
  }

  it.each<[string, string, string[]]>([
    ['eka', LOS_ANGELES, ['CAZ101', 'CAZ103', 'CAZ109']],
    [
      'hfo', 'Pacific/Honolulu',
      [
        'HIZ003', 'HIZ029', 'HIZ030', 'HIZ031', 'HIZ006', 'HIZ007', 'HIZ009', 'HIZ032', 'HIZ033', 'HIZ034', 'HIZ035',
        'HIZ017', 'HIZ018', 'HIZ045', 'HIZ046', 'HIZ047', 'HIZ048', 'HIZ049', 'HIZ050', 'HIZ052', 'HIZ053', 'HIZ054',
        'HIZ023', 'HIZ026', 'HIZ051'
      ]
    ],
    ['mfr', LOS_ANGELES, ['ORZ021', 'ORZ022']],
    ['mtr', LOS_ANGELES, ['CAZ505', 'CAZ509', 'CAZ529', 'CAZ530']],
    ['pqr', LOS_ANGELES, ['WAZ201', 'ORZ101', 'ORZ102', 'ORZ103']],
    // One segment of an office that publishes the word elsewhere.
    ['lox', LOS_ANGELES, ['CAZ340', 'CAZ346']]
  ])('%s publishes no risk word: nothing, and only the word is missing', (name, timeZone, zones) => {
    const source = fixture(name);
    for (const zone of zones) {
      expect(words(source, zone, timeZone)).toBeNull();
      expect(words(withTuesdayRisk(source), zone, timeZone)).toBe('Tuesday: Low.');
    }
  });

  it('gives nothing for a zone that the text does not list', () => {
    for (const zone of ['MPZ004', 'MPZ000', 'GUZ002', 'GUZ003']) expect(words(fixture('gum'), zone, GUAM)).toBeNull();
    for (const zone of ['FLZ142', 'GAZ141', 'GAZ347', 'FLZ348']) expect(words(fixture('mlb'), zone, NEW_YORK)).toBeNull();
  });

  it('reads a text with CRLF line ends', () => {
    const source = fixture('tae');
    source.productText = source.productText.replace(/\n/g, '\r\n');
    expect(words(source, 'FLZ112', CHICAGO)).toBe('Monday: Moderate. Tuesday: High.');
    expect(words(source, 'FLZ114', NEW_YORK)).toContain('Tuesday: W Facing Beaches Moderate, S Facing Beaches High');
  });

  it('drops the days that have ended, and never says today', () => {
    // Expires at 09:00Z (03:00 CST) on Tuesday.
    const mob = fixture('mob');
    expect(words(mob, 'ALZ265', CHICAGO, '2026-12-21T23:59:00-06:00')).toBe('Monday: Low. Monday night: Low. Tuesday: High.');
    const after = selectRipCurrentRisk(mob, 'ALZ265', CHICAGO, Date.parse('2026-12-22T00:30:00-06:00'));
    expect(after?.days).toEqual([{ name: 'Tuesday', values: [{ level: 'High' }] }]);
    // The headline is as published; the days below it are named.
    const [headline, days] = formatRipCurrentBlock(after!, 'MOB').split('\n\n');
    expect(headline).toBe(
      '**NWS headline when issued:** HIGH RIP CURRENT RISK IN EFFECT FROM TUESDAY AFTERNOON THROUGH THURSDAY AFTERNOON'
    );
    expect(days).toBe('**Rip current risk (NWS Mobile, ALZ265):** Tuesday: High.');
  });

  it('keeps an afternoon range until its last date has ended', () => {
    // Issued on Friday at 20:18 PST; the expiry is moved to Sunday 01:00 PST.
    const text = fixture('lox-no-full-stop');
    text.productText = text.productText.replace(/-192300-/g, '-200900-');
    expect(words(text, 'CAZ349', LOS_ANGELES, '2026-12-19T23:59:00-08:00')).toBe(
      'Friday afternoon through Saturday: High. Sunday: Moderate.'
    );
    expect(words(text, 'CAZ349', LOS_ANGELES, '2026-12-20T00:00:00-08:00')).toBe('Sunday: Moderate.');
  });
});

describe('surf zone forecast: day headings', () => {
  const at = (body: string, issued: string, expiry: string) =>
    words(product(body, `FLZ173-${expiry}-`, issued), 'FLZ173', NEW_YORK);
  const block = (heading: string, level: string) => `${heading}\nRip Current Risk*....${level}.\n`;

  it.each([
    ['.REST OF TODAY...', 'Monday: Low.'],
    ['.TONIGHT...', 'Monday night: Low.'],
    ['.MONDAY...', 'Monday: Low.'],
    ['.TUESDAY NIGHT...', 'Tuesday night: Low.'],
    ['.WEDNESDAY...', 'Wednesday: Low.'],
    ['.WEDNESDAY NIGHT...', 'Wednesday night: Low.'],
    ['.THIS AFTERNOON THROUGH TUESDAY...', 'Monday afternoon through Tuesday: Low.'],
    ['.THROUGH MONDAY...', 'Through Monday: Low.']
  ])('%s at 15:00', (heading, expected) => {
    expect(at(block(heading, 'Low'), '2026-12-21T20:00:00Z', '222000')).toBe(expected);
  });

  it.each([
    '.THURSDAY...', '.SUNDAY...', '.THROUGH THURSDAY...', '.THIS AFTERNOON THROUGH THURSDAY...',
    '.THIS AFTERNOON THROUGH MONDAY...', '.THIS AFTERNOON...', '.THROUGH TUESDAY NIGHT...', '.THROUGH TONIGHT...',
    '.REST OF TONIGHT...', '.CHRISTMAS DAY...', '.EXTENDED...', '.SOMEDAY...', '.Tuesday...', ' .TUESDAY...',
    'TUESDAY...', '.TUESDAY.', '.TUESDAY..', '...TUESDAY...'
  ])('%s is not named', (heading) => {
    const body = block(heading, 'Low');
    expect(at(body, '2026-12-21T20:00:00Z', '222000')).toBeNull();
    expect(at(block('.TUESDAY...', 'Low') + block('.EXTENDED...', 'High'), '2026-12-21T20:00:00Z', '222000')).toBe('Tuesday: Low.');
  });

  it('skips a relative word in the night, unless a today block says which day it is', () => {
    const night = '2026-12-21T10:59:00Z'; // 05:59 EST
    const tonight = block('.TONIGHT...', 'High');
    const afternoon = block('.THIS AFTERNOON THROUGH TUESDAY...', 'Moderate');
    expect(at(tonight + block('.TUESDAY...', 'Low'), night, '212200')).toBe('Tuesday: Low.');
    expect(at(afternoon, night, '212200')).toBeNull();
    expect(at(tonight + afternoon, '2026-12-21T11:00:00Z', '212200')).toBe(
      'Monday night: High. Monday afternoon through Tuesday: Moderate.'
    );
    expect(at(block('.TODAY...', 'Low') + tonight, night, '212200')).toBe('Monday: Low. Monday night: High.');
    expect(at(block('.REST OF TODAY...', 'Low') + tonight, night, '212200')).toBe('Monday: Low. Monday night: High.');
    // The today block comes after it.
    expect(at(tonight + block('.TODAY...', 'Low'), night, '212200')).toBe('Monday: Low.');
  });

  it.each([
    '.CHRISTMAS DAY...', '.EXTENDED...', '.WEDNESDAY...Surf height 2 feet.', '.THURSDAY...', ' .WEDNESDAY...',
    'WEDNESDAY...', '..WEDNESDAY...', `.${'LONG '.repeat(50)}...`
  ])('the word under %s is not given to the day before it', (heading) => {
    const word = 'Rip Current Risk*....High.\n';
    expect(read(`${MONDAY_LOW}\n.TUESDAY...\nSurf Height....1 foot.\n${heading}\n${word}`)).toBe('Monday: Low.');
    // It ends a day that has its word, too. An indented one may be a place, so it drops that day.
    expect(read(`.TODAY...\nRip Current Risk*....Low.\n${heading}\n${word}`)).toBe(
      heading.startsWith(' ') ? null : 'Monday: Low.'
    );
    // The control: with no heading between them the word is Tuesday's.
    expect(read(`${MONDAY_LOW}\n.TUESDAY...\n${word}`)).toBe('Monday: Low. Tuesday: High.');
  });

  it.each([
    '...TUESDAY...', '....TUESDAY...', 'TUESDAY...Sunny.', 'TUESDAY', 'Tuesday...', '#TUESDAY...',
    '\u200B.TUESDAY...', 'REST OF TODAY...Sunny.', ''
  ])('the word under the damaged heading %j is not given to a day that has none', (heading) => {
    const word = 'Rip Current Risk*....Low.';
    for (const above of ['Surf Height....1 foot.\n', ...(heading === '' ? [] : [''])]) {
      expect(read(`.TODAY...\n${above}${heading}\n${word}\n\n.WEDNESDAY...\nRip Current Risk*....High.\n`)).toBe(
        'Wednesday: High.'
      );
    }
    // After a day that has its word, which of the two is meant is not known.
    expect(read(`.TODAY...\nRip Current Risk*....High.\n${heading}\n${word}\n`)).toBeNull();
    // Three dots and no closing ones open a headline, which then runs into the risk line.
    expect(read(`.TODAY...\nSurf Height....1 foot.\n...TUESDAY\n${word}\n`)).toBeNull();
    // The control: the heading as it should be.
    expect(read(`.TODAY...\nSurf Height....1 foot.\n.TUESDAY...\n\n${word}\n`)).toBe('Tuesday: Low.');
  });

  it('refuses the segment when two blocks have one name', () => {
    expect(read(MONDAY_LOW + TUESDAY_HIGH + TUESDAY_HIGH)).toBeNull();
    expect(read('.TODAY...\nSurf Height....1 foot.\n.MONDAY...\nRip Current Risk....Low.\n')).toBeNull();
    expect(read(MONDAY_LOW + TUESDAY_HIGH)).toBe('Monday: Low. Tuesday: High.');
  });

  it('counts days by the calendar across a clock change', () => {
    // Saturday 23:30 EST before the change of 14 March 2027, then Saturday 23:30 EDT before that of 7 November.
    const body = block('.SUNDAY...', 'Low') + block('.MONDAY...', 'High') + block('.TUESDAY...', 'Moderate');
    expect(at(body, '2027-03-14T04:30:00Z', '150600')).toBe('Sunday: Low. Monday: High.');
    expect(at(body, '2027-11-07T03:30:00Z', '080600')).toBe('Sunday: Low. Monday: High.');
    const autumn = product(body, 'FLZ173-080600-', '2027-11-07T03:30:00Z');
    expect(words(autumn, 'FLZ173', NEW_YORK, '2027-11-07T23:59:00-05:00')).toBe('Sunday: Low. Monday: High.');
    expect(words(autumn, 'FLZ173', NEW_YORK, '2027-11-08T00:00:00-05:00')).toBe('Monday: High.');
  });
});

describe('surf zone forecast: values', () => {
  it.each([
    ['Rip Current Risk*...........High. ', 'High'],
    ['Rip Current Risk............Moderate.', 'Moderate'],
    ['Rip Current Risk...Low.', 'Low'],
    ['Rip Current Risk*.............High', 'High'],
    ['Rip Current Risk.....High *. \t ', 'High'],
    ['Rip Current Risk.....High *', 'High']
  ])('reads %j', (line, level) => {
    expect(read(monday(line))).toBe(`Monday: ${level}. Tuesday: High.`);
  });

  it.each([
    'Rip Current Risk*....HIGH.', 'Rip Current Risk*....high.', 'Rip Current Risk*....High risk.',
    'Rip Current Risk*....Low to Moderate.', 'Rip Current Risk*....Moderate/High.', 'Rip Current Risk*....Extreme.',
    'Rip Current Risk*....High..', 'Rip Current Risk*.... High.', 'Rip Current Risk*....', 'Rip Current Risk*..High.',
    'Rip Current Risk**...High.', 'Rip Current Risk: High.', 'RIP CURRENT RISK....High.', '  Rip Current Risk*....High.',
    `Rip Current Risk*${'.'.repeat(181)}High`
  ])('drops only the day of %j', (line) => {
    expect(read(monday(line))).toBe('Tuesday: High.');
  });

  it('reads a line of 200 characters', () => {
    const line = `Rip Current Risk*${'.'.repeat(179)}High`;
    expect(line).toHaveLength(200);
    expect(read(monday(line))).toBe('Monday: High. Tuesday: High.');
    // The length counts the padding.
    expect(read(monday(`${line} `))).toBe('Tuesday: High.');
  });

  it('never prints a word whose sentence goes on below it', () => {
    const line = 'Rip Current Risk*...........Low';
    expect(read(monday(line, '                            to High. '))).toBe('Tuesday: High.');
    expect(read(monday(`${line}.`, '', '   East Coast...............High. '))).toBe('Tuesday: High.');
    expect(read(monday(line))).toBe('Monday: Low. Tuesday: High.');
  });

  it('drops a day with two risk lines, readable or not', () => {
    const line = 'Rip Current Risk*....Low.';
    expect(read(monday(line, line))).toBe('Tuesday: High.');
    expect(read(monday(line, 'Rip Current Risk*....Extreme.'))).toBe('Tuesday: High.');
    expect(read(monday(line))).toBe('Monday: Low. Tuesday: High.');
  });

  it.each([
    'Rip  Current Risk*....High.', 'Rip\tCurrent Risk*....High.', 'Rip Current \t Risk*....High.',
    'Rip\u00A0Current Risk*....High.', 'Rip\u200B Current Risk*....High.', '\u200BRip Current Risk*....High.',
    'R\u200Bip Current Risk*....High.', '* Rip Current Risk....High.', 'Rip-Current Risk....High.',
    'Rip Currents Risk....High.', 'Rip Current\nRisk*....High.', 'RIP CURRENT RISK HIGH'
  ])('sees the second risk line %j, above or below the first', (other) => {
    const line = 'Rip Current Risk*....Low.';
    const height = 'Surf Height....1 foot.';
    expect(read(monday(line, other))).toBe('Tuesday: High.');
    expect(read(monday(line, height, other))).toBe('Tuesday: High.');
    expect(read(monday(other, line))).toBe('Tuesday: High.');
    expect(read(monday(other, height, line))).toBe('Tuesday: High.');
    // Prose that speaks of rip currents is no second word.
    expect(read(monday(line, height, 'Remarks....Swim near a lifeguard.', '* Low Risk of rip currents - Strong', 'rip currents are rare.'))).toBe(
      'Monday: Low. Tuesday: High.'
    );
  });

  it.each([
    'South Coast....High.', 'South Coast..High.', 'South Coast....Very High.', 'South Coast', 'to High.', 'High.',
    '\u200B   South Coast....High.'
  ])('drops a day with %j straight below its word, a gap between them or not', (line) => {
    for (const above of [['Rip Current Risk*....Low.'], ['Rip Current Risk*...', '   East Coast....Low.']]) {
      expect(read(monday(...above, line))).toBe('Tuesday: High.');
      expect(read(monday(...above, '', line))).toBe('Tuesday: High.');
      expect(read(monday(...above))).toMatch(/^Monday: (?:East Coast )?Low\. Tuesday: High\.$/);
    }
  });

  it.each([
    'Surf Height', 'Surf Temperature...', 'Swell/Period', 'Offshore Swell...', 'Offshore Waves...',
    'Water Temperature...', 'High Temperature...', 'Low Temperature...', 'Max Heat Index...', 'UV Index**....Low. ',
    'Thunderstorm Potential**....High.', 'Thunderstorm Potential....None.', 'Waterspout Risk**...', 'Weather...',
    'Wind...', 'Winds...', 'Tides...', 'Astronomical Tides...', 'Sunrise...', 'Sunset...', 'Remarks...None.'
  ])('reads a day whose next field is %j', (field) => {
    expect(read(monday('Rip Current Risk*....Low.', field))).toBe('Monday: Low. Tuesday: High.');
    expect(read(monday('Rip Current Risk*...', '   East Coast....Low.', '   South Coast....High.', '', field))).toBe(
      'Monday: East Coast Low, South Coast High. Tuesday: High.'
    );
  });

  it('gives a day with no risk line no word', () => {
    expect(read(`.TODAY...\nSurf Height....1 foot.\n\n${TUESDAY_HIGH}`)).toBe('Tuesday: High.');
    expect(read('.TODAY...\nSurf Height....1 foot.\n')).toBeNull();
  });

  describe('the split form', () => {
    const split = (...places: string[]) => read(monday('Rip Current Risk*...', ...places));

    it('keeps every place with its own word, in order', () => {
      expect(split('   North Side...Low. ', '   South Side....High *. ', '   St. Mary\'s/K-9 & Co....Moderate')).toBe(
        'Monday: North Side Low, South Side High, St. Mary\'s/K-9 & Co Moderate. Tuesday: High.'
      );
      expect(split('      East  facing reefs....High. ')).toBe('Monday: East facing reefs High. Tuesday: High.');
    });

    it.each<[string, string[]]>([
      ['a bad word at one place of three', ['   A....Low.', '   B....Extreme.', '   C....High.']],
      ['a place with no word', ['   A....Low.', '   B....']],
      ['a place in capitals with no word', ['   A....Low.', '   EAST COAST....']],
      ['a place that opens with a dot', ['   A....Low.', '   .B....High.']],
      ['a wrapped line', ['   A....Low.', '            to High.']],
      ['a gap before the last place', ['   A....Low.', '', '   B....High.']],
      ['one place twice', ['   A....Low.', '   A....High.']],
      ['two dots', ['   A....Low.', '   B..High.']],
      ['no place name', ['   ....Low.']],
      ['a place with a mark', ['   # A....Low.']],
      ['a place with a backtick', ['   `A`....Low.']],
      ['a place with a direction mark', ['   A\u202E B....Low.']],
      ['a place with no letter', ['   12....Low.']],
      ['a place of 41 characters', [`   ${'A'.repeat(41)}....Low.`]],
      ['nine places', [...'ABCDEFGHI'].map((name) => `   ${name}....Low.`)],
      ['an overlong line', ['   A....Low.', `   B${'.'.repeat(200)}High.`]],
      ['no place at all', []],
      ['a place that is not indented', ['A....Low.']]
    ])('%s drops the day', (_case, places) => {
      expect(split(...places)).toBe('Tuesday: High.');
    });

    it.each([
      ['S Facing Beaches', 'Monday: W Facing Beaches Low, S Facing Beaches Low, State Park Beaches Low.'],
      ['State Park Beaches', 'Monday: W Facing Beaches Low, S Facing Beaches Low, State Park Beaches Low.']
    ])('Tallahassee: a day whose %s lost its indentation is dropped whole', (place, monday) => {
      const tae = fixture('tae');
      const tuesday = tae.productText.indexOf('.TUESDAY...', tae.productText.indexOf('FLZ114-'));
      expect(words(tae, 'FLZ114', NEW_YORK)).toBe(
        `${monday} Tuesday: W Facing Beaches Moderate, S Facing Beaches High, State Park Beaches High.`
      );
      const damaged = tae.productText.slice(tuesday).replace(`   ${place}`, place);
      expect(damaged).not.toBe(tae.productText.slice(tuesday));
      expect(words({ ...tae, productText: tae.productText.slice(0, tuesday) + damaged }, 'FLZ114', NEW_YORK)).toBe(monday);
    });

    it('takes a place of 40 characters, and eight places', () => {
      const name = 'A'.repeat(40);
      expect(split(`   ${name}....Low.`)).toBe(`Monday: ${name} Low. Tuesday: High.`);
      expect(split(...[...'ABCDEFGH'].map((place) => `   ${place}....Low.`))).toBe(
        'Monday: A Low, B Low, C Low, D Low, E Low, F Low, G Low, H Low. Tuesday: High.'
      );
    });
  });

  it('never reads the legend below &&', () => {
    const noTuesdayWord = `${MONDAY_LOW}\n.TUESDAY...\nSurf Height....3 feet.\n`;
    expect(read(`${noTuesdayWord}\n&&\n\nRip Current Risk....High.\n`)).toBe('Monday: Low.');
    expect(read(`${noTuesdayWord}\n&& \t\nRip Current Risk....High.\n`)).toBe('Monday: Low.');
    // The same line above it, as the first of its day, is Tuesday's word.
    expect(read(`${MONDAY_LOW}\n.TUESDAY...\nRip Current Risk....High.\n\n&&\n`)).toBe('Monday: Low. Tuesday: High.');
    // The captured legend stands beside a readable last day.
    expect(read(`${MONDAY_LOW}${TUESDAY_HIGH}\n&&\n\nRip Current Risk Category\n* Low Risk - The risk is low.\n`)).toBe(
      'Monday: Low. Tuesday: High.'
    );
  });

  it('does not read a day block above the zone line', () => {
    const source = product(TUESDAY_HIGH);
    source.productText = source.productText.replace('FLZ173-', `${MONDAY_LOW}\nFLZ173-`);
    expect(words(source, 'FLZ173', NEW_YORK)).toBe('Tuesday: High.');
  });
});

describe('surf zone forecast: the headline', () => {
  const DAYS = `${MONDAY_LOW}\n${TUESDAY_HIGH}`;
  const READ = 'Monday: Low. Tuesday: High.';
  /** The headlines and the words with `lines` between the zone line and the days. */
  function under(...lines: string[]): [string[], string] | null {
    const source = product(`${lines.join('\n')}\n\n${DAYS}`);
    const risk = selectRipCurrentRisk(source, 'FLZ173', NEW_YORK, Date.parse('2026-12-21T08:20:00Z'));
    return risk && [risk.headlines, words(source, 'FLZ173', NEW_YORK)!];
  }

  it('keeps the slashes and the wrap of a text with two clocks', () => {
    expect(headlineOf(fixture('tae-two-clocks'), 'FLZ114', NEW_YORK)).toBe(
      'HIGH RIP CURRENT RISK IN EFFECT UNTIL 7 PM EST /6 PM CST/ THIS EVENING'
    );
  });

  it.each<[string, string[], string]>([
    ['one line', ['...HIGH RIP CURRENT RISK...'], 'HIGH RIP CURRENT RISK'],
    ['the plural, in mixed case', ['...High risk of Rip Currents today...'], 'High risk of Rip Currents today'],
    ['padding, a wrap and a fourth dot', ['...HIGH RIP \t', '  CURRENT  RISK.... '], 'HIGH RIP CURRENT RISK'],
    ['four lines', ['...HIGH', 'RIP', 'CURRENT', 'RISK...'], 'HIGH RIP CURRENT RISK'],
    ['every mark that is allowed', ["...RIP CURRENT: A/B, C.D; E'S & (F) 1-2..."], "RIP CURRENT: A/B, C.D; E'S & (F) 1-2"],
    ['200 characters', [`...RIP CURRENT ${'A'.repeat(188)}...`], `RIP CURRENT ${'A'.repeat(188)}`]
  ])('reads %s', (_case, lines, expected) => {
    expect(under(...lines)).toEqual([[expected], READ]);
  });

  it('keeps no headline that does not name rip currents', () => {
    expect(under('...HIGH SURF ADVISORY...', '...COASTAL FLOOD WATCH FROM 4 AM', 'TODAY...')).toEqual([[], READ]);
    // Not even one that cannot be read.
    expect(under('...HIGH SURF ADVISORY', '', `...${'A'.repeat(300)}...`, '...*SURF*...')).toEqual([[], READ]);
    expect(under('...HIGH SURF ADVISORY...', '...HIGH RIP CURRENT RISK...', '...HEAVY RAIN...')).toEqual([
      ['HIGH RIP CURRENT RISK'], READ
    ]);
  });

  it('prints up to three, in order, and refuses four', () => {
    const three = ['...HIGH RIP CURRENT RISK TODAY...', '...LOW RIP CURRENT RISK TUESDAY...', '...RIP CURRENTS...'];
    expect(under(...three)?.[0]).toEqual(['HIGH RIP CURRENT RISK TODAY', 'LOW RIP CURRENT RISK TUESDAY', 'RIP CURRENTS']);
    expect(headlineOf(product(`${three.join('\n')}\n\n${DAYS}`), 'FLZ173', NEW_YORK)).toBe(
      'HIGH RIP CURRENT RISK TODAY ... LOW RIP CURRENT RISK TUESDAY ... RIP CURRENTS'
    );
    expect(under(...three, '...HIGH RIP CURRENT RISK...')).toBeNull();
  });

  it.each<[string, string[]]>([
    ['no closing dots', ['...HIGH RIP CURRENT RISK']],
    ['two closing dots', ['...HIGH RIP CURRENT RISK..']],
    ['no closing dots before the next headline', ['...HIGH RIP CURRENT RISK', '...HIGH SURF ADVISORY...']],
    ['a blank line in it', ['...HIGH RIP CURRENT', '', 'RISK...']],
    ['a blank line between the two words', ['...HIGH RIP', '', 'CURRENT RISK...']],
    ['the two words in two headlines', ['...HIGH RISK OF RIP...', '...CURRENTS TODAY...']],
    ['a cut after the first word', ['...HIGH RISK OF RIP']],
    ['a zero-width space between the words', ['...HIGH RIP\u200B CURRENT RISK...']],
    ['a zero-width space for the space', ['...HIGH RIP\u200BCURRENT RISK...']],
    ['a zero-width space in a word', ['...HIGH RIP CUR\u200BRENT RISK...']],
    ['a soft hyphen in a word', ['...HIGH RIP CUR\u00ADRENT RISK...']],
    ['a hyphen between the words', ['...HIGH RIP-CURRENT RISK...']],
    ['no space between the words', ['...HIGH RIPCURRENT RISK...']],
    ['five lines', ['...HIGH', 'RIP', 'CURRENT', 'RISK', 'TODAY...']],
    ['201 characters', [`...RIP CURRENT ${'A'.repeat(189)}...`]],
    ['a mark', ['...HIGH *RIP CURRENT* RISK...']],
    ['a backtick', ['...HIGH RIP CURRENT RISK `x`...']],
    ['a link', ['...HIGH RIP CURRENT RISK [x](y)...']],
    ['a tag', ['...HIGH RIP CURRENT RISK <b>...']],
    ['a direction mark', ['...HIGH RIP CURRENT RISK\u202E NOW...']],
    ['a no-break space in the words', ['...HIGH RIP\u00A0CURRENT RISK...']],
    ['the words with no dots', ['HIGH RIP CURRENT RISK']],
    ['the words over two lines with no dots', ['There is a high risk of rip', 'currents today.']],
    ['the words beside a good headline', ['...HIGH RIP CURRENT RISK...', 'Rip currents are likely.']],
    ['an indented headline', [' ...HIGH RIP CURRENT RISK...']],
    ['two opening dots', ['..HIGH RIP CURRENT RISK...']],
    ['two opening dots and two wraps', ['..HIGH', 'RISK OF RIP', 'CURRENTS TODAY...']],
    ['one opening dot', ['.HIGH RIP CURRENT RISK...']],
    ['two opening dots and the words after two wraps', ['..HIGH', 'RISK OF', 'RIP CURRENTS TODAY...']],
    ['one opening dot and a wrap', ['.HIGH RISK OF RIP', 'CURRENTS TODAY...']],
    ['one opening dot and the words after a wrap', ['.HIGH RISK', 'OF RIP CURRENTS TODAY...']],
    ['a risk line above the days', ['TODAY...', 'Rip Current Risk*....High.']]
  ])('refuses the segment for %s', (_case, lines) => {
    expect(under(...lines)).toBeNull();
    // The control: the same lines without the words change nothing.
    expect(under(...lines.map((line) => line.replace(/rip/gi, 'BIG')))).toEqual([[], READ]);
  });

  it('refuses the segment for a first word that is broken in two', () => {
    expect(under('There is a high risk of r', 'ip currents today.')).toBeNull();
    expect(under('...HIGH R', '', 'IP CURRENT RISK...')).toBeNull();
    expect(under('...HIGH SURF', '', 'ADVISORY...')).toEqual([[], READ]);
  });

  it('refuses the segment when a one-dot line never closes: it may be a wrapped headline', () => {
    expect(under('.HIGH', 'RISK OF', 'RIP CURRENTS TODAY...')).toBeNull();
    expect(read(`${MONDAY_LOW}\n.HIGH\nRISK OF\nRIP CURRENTS TODAY...\n\n${TUESDAY_HIGH}`)).toBeNull();
    // The control: a heading that closes on its next line.
    expect(under('.HIGH', 'SURF TODAY...')).toEqual([[], READ]);
  });

  it.each(['RIP\n\nCURRENT', 'RIP\u200B CURRENT', 'RIP \u2060CURRENT', 'R\u200BIP CURRENT'])(
    'San Juan: no lower word is printed alone when the High headline is damaged: %j',
    (broken) => {
      const sju = fixture('sju-evening-high');
      const withWords = (between: string) => ({ ...sju, productText: sju.productText.replaceAll('RIP CURRENT', between) });
      expect(words(withWords(broken), 'PRZ010', PUERTO_RICO)).toBeNull();
      // The control: a wrap is no damage.
      expect(words(withWords('RIP\nCURRENT'), 'PRZ010', PUERTO_RICO)).toBe('Sunday: Moderate. Monday: Low.');
      expect(headlineOf(withWords('RIP\nCURRENT'), 'PRZ010', PUERTO_RICO)).toBe(
        'HIGH RIP CURRENT RISK IN EFFECT UNTIL 6 PM AST THIS EVENING'
      );
    }
  );

  it('refuses the segment for a rip current headline among the days', () => {
    const among = (...lines: string[]) => read(`${MONDAY_LOW}\n${lines.join('\n')}\n\n${TUESDAY_HIGH}`);
    expect(among('...HIGH RIP CURRENT RISK...')).toBeNull();
    expect(among('...HIGH RISK OF RIP', 'CURRENTS TODAY...')).toBeNull();
    expect(among('...HIGH RIP CURRENT RISK')).toBeNull();
    expect(among('...HIGH RISK OF RIP', '', 'CURRENTS TODAY...')).toBeNull();
    expect(among('...HIGH RIP\u200BCURRENT RISK...')).toBeNull();
    expect(among('.HIGH RIP CURRENT RISK...')).toBeNull();
    expect(among('...HIGH SURF ADVISORY...')).toBe(READ);
    // The prose of a later day is not a headline.
    expect(among('.WEDNESDAY...High rip current risk*. Sunny.')).toBe(READ);
    // Under a heading that is skipped, too.
    expect(read(`.EXTENDED...\n...HIGH RIP CURRENT RISK...\n\n${DAYS}`)).toBeNull();
    expect(read(`.EXTENDED...\n...HIGH SURF ADVISORY...\n\n${DAYS}`)).toBe(READ);
  });

  it('prints nothing for a headline with no readable day', () => {
    const headline = '...HIGH RIP CURRENT RISK...\n\n';
    expect(read(`${headline}.TODAY...\nSurf Height....1 foot.\n`)).toBeNull();
    expect(read(headline)).toBeNull();
    expect(read(`${headline}${MONDAY_LOW}`)).toBe('Monday: Low.');
  });

  it('does not read a headline of another zone, or one below &&', () => {
    const source = product(`...HIGH RIP CURRENT RISK...\n\n${DAYS}`, 'FLZ172-212200-');
    source.productText += segment(`${DAYS}\n&&\n\n...HIGH RIP CURRENT RISK...\n`);
    expect(headlineOf(source, 'FLZ172', NEW_YORK)).toBe('HIGH RIP CURRENT RISK');
    expect(headlineOf(source, 'FLZ173', NEW_YORK)).toBeNull();
  });
});

describe('surf zone forecast: refusals', () => {
  const body = MONDAY_LOW + TUESDAY_HIGH;
  const both = 'Monday: Low. Tuesday: High.';

  it('stops at the expiry', () => {
    const source = product(body); // 212200
    expect(words(source, 'FLZ173', NEW_YORK, '2026-12-21T21:59:59.999Z')).toBe(both);
    expect(words(source, 'FLZ173', NEW_YORK, '2026-12-21T22:00:00Z')).toBeNull();
    expect(words(source, 'FLZ173', NEW_YORK, '2026-12-21T22:01:00Z')).toBeNull();
  });

  it.each([
    ['230811', both], // 48 h after the issue
    ['230812', null],
    ['210812', both],
    ['210811', null], // the issue time itself
    ['210810', null],
    ['202200', null],
    ['322200', null],
    ['002200', null],
    ['212460', null],
    ['212360', null],
    ['212400', null],
    ['220000', both]
  ])('expiry %s', (expiry, expected) => {
    expect(words(product(body, `FLZ173-${expiry}-`), 'FLZ173', NEW_YORK, '2026-12-21T08:11:30Z')).toBe(expected);
  });

  it('refuses an expiry before the issue time of a text stamped ahead', () => {
    const now = '2026-12-21T07:30:00Z';
    expect(words(product(body, 'FLZ173-210800-'), 'FLZ173', NEW_YORK, now)).toBeNull();
    expect(words(product(body, 'FLZ173-210900-'), 'FLZ173', NEW_YORK, now)).toBe(both);
  });

  it('refuses an issue date that would roll into the next month', () => {
    const now = Date.parse('2026-03-02T08:20:00Z');
    const day = '.TODAY...\nRip Current Risk....Low.\n';
    expect(words(product(day, 'FLZ173-022200-', '2026-02-30T08:11:00Z'), 'FLZ173', NEW_YORK, now)).toBeNull();
    expect(words(product(day, 'FLZ173-022200-', '2026-03-02T08:11:00Z'), 'FLZ173', NEW_YORK, now)).toBe('Monday: Low.');
  });

  it('reads an expiry in the next month and the next year', () => {
    // Thursday 31 December 2026, 04:00 EST.
    const yearEnd = '.TODAY...\nRip Current Risk....Low.\n.FRIDAY...\nRip Current Risk....High.\n';
    const source = product(yearEnd, 'FLZ173-010900-', '2026-12-31T09:00:00Z');
    expect(words(source, 'FLZ173', NEW_YORK, '2026-12-31T10:00:00Z')).toBe('Thursday: Low. Friday: High.');
    expect(words(source, 'FLZ173', NEW_YORK, '2027-01-01T08:59:00Z')).toBe('Friday: High.');
    expect(words(source, 'FLZ173', NEW_YORK, '2027-01-01T09:00:00Z')).toBeNull();
    // 31 November does not exist, and 31 December is a month away.
    expect(words(product(body, 'FLZ173-310900-', '2026-11-30T09:00:00Z'), 'FLZ173', NEW_YORK)).toBeNull();
    expect(words(product(body, 'FLZ173-010900-', '2026-11-30T09:00:00Z'), 'FLZ173', NEW_YORK)).toBe(both);
  });

  it('refuses a text issued over 30 hours ago', () => {
    const source = product(body, 'FLZ173-222200-');
    const issued = Date.parse('2026-12-21T08:11:00Z');
    expect(words(source, 'FLZ173', NEW_YORK, issued + 30 * HOUR)).toBe('Tuesday: High.');
    expect(words(source, 'FLZ173', NEW_YORK, issued + 30 * HOUR + 1)).toBeNull();
    expect(words(source, 'FLZ173', NEW_YORK, issued + 30 * HOUR + MINUTE)).toBeNull();
  });

  it('refuses a text stamped more than 60 minutes ahead', () => {
    const issued = Date.parse('2026-12-21T08:11:00Z');
    expect(words(product(body), 'FLZ173', NEW_YORK, issued - 60 * MINUTE)).toBe(both);
    expect(words(product(body), 'FLZ173', NEW_YORK, issued - 60 * MINUTE - 1)).toBeNull();
    expect(words(product(body), 'FLZ173', NEW_YORK, issued - 61 * MINUTE)).toBeNull();
  });

  it.each([
    '2026-12-21T08:11:00', '2026-12-21', 'Mon, 21 Dec 2026 08:11:00 GMT', '2026-02-30T08:11:00Z', '2026-12-21T25:11:00Z', ''
  ])('refuses the issue time %j', (issuanceTime) => {
    const now = Date.parse('2026-12-21T08:20:00Z');
    expect(words(product(body, undefined, issuanceTime), 'FLZ173', NEW_YORK, now)).toBeNull();
    expect(words(product(body, undefined, '2026-12-21T03:11:00-05:00'), 'FLZ173', NEW_YORK, now)).toBe(both);
  });

  it('refuses a zone in two live segments, and reads the live one beside an expired one', () => {
    const now = '2026-12-21T12:00:00Z';
    const pair = (first: string, second: string) => {
      const source = product(MONDAY_LOW, first);
      source.productText += segment(TUESDAY_HIGH, second);
      return words(source, 'FLZ173', NEW_YORK, now);
    };
    expect(pair('FLZ173-212200-', 'FLZ172>174-212200-')).toBeNull();
    expect(pair('FLZ173-211100-', 'FLZ173-212200-')).toBe('Tuesday: High.');
    expect(pair('FLZ173-212200-', 'FLZ173-211100-')).toBe('Monday: Low.');
    expect(pair('FLZ173-212200-', 'FLZ172-212200-')).toBe('Monday: Low.');
    // A live twin with no word still makes the zone unclear.
    const source = product(MONDAY_LOW);
    source.productText += segment('.TODAY...\nSurf Height....1 foot.');
    expect(words(source, 'FLZ173', NEW_YORK)).toBeNull();
  });

  it('refuses a piece that is cut, or that holds two zone lines', () => {
    const cut = product(body);
    cut.productText = cut.productText.replace('$$', '');
    expect(words(cut, 'FLZ173', NEW_YORK)).toBeNull();
    const joined = product(MONDAY_LOW);
    joined.productText = joined.productText.replace('$$', '') + segment(TUESDAY_HIGH, 'FLZ172-212200-');
    expect(words(joined, 'FLZ173', NEW_YORK)).toBeNull();
    expect(words(joined, 'FLZ172', NEW_YORK)).toBeNull();
    expect(words(product(body), 'FLZ173', NEW_YORK)).toBe(both);
  });

  it.each([
    ['FLZ173-212200-', both],
    ['FLZ141-173-212200-', both],
    ['GAZ154-FLZ171>174-212200-', both],
    ['FLZ141-\n173-\n212200-', both],
    [`${'FLZ001-\n'.repeat(8)}173-\n212200-`, both], // ten lines
    [`${'FLZ001-\n'.repeat(9)}173-\n212200-`, null], // eleven
    ['FLZ141-17\n3-212200-', null], // it wraps at a hyphen only
    ['FLZ173-212200', null],
    ['FLZ173-2122-', null],
    ['FLZ173', null],
    ['FLZ174>172-212200-', null],
    ['FLZ173-FLC086-212200-', null],
    ['FLC173-212200-', null],
    ['FLZ173-14-212200-', null],
    ['FLZ173-ALL-212200-', null],
    ['GAZ173-212200-', null],
    [`FLZ173-${'174-'.repeat(47)}212200-`, null] // 202 characters
  ])('zone line %j', (zoneLine, expected) => {
    expect(words(product(body, zoneLine), 'FLZ173', NEW_YORK)).toBe(expected);
  });

  describe('the size of the text', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('refuses a text over the limit whole, with one warn that names no place', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const source = product(body);
      // Two bytes for each added character: the limit counts bytes.
      const room = 262_144 - Buffer.byteLength(source.productText);
      source.productText += 'é'.repeat(Math.floor(room / 2)) + 'x'.repeat(room % 2);
      expect(Buffer.byteLength(source.productText)).toBe(262_144);
      expect(words(source, 'FLZ173', NEW_YORK)).toBe(both);
      expect(warn).not.toHaveBeenCalled();
      source.productText += 'x';
      expect(words(source, 'FLZ173', NEW_YORK)).toBeNull();
      expect(warn.mock.calls).toEqual([
        ['Surf zone forecast text exceeds the size limit', { bytes: 262_145, maxBytes: 262_144, securityEvent: true }]
      ]);
    });
  });

  it('refuses a zone, a time zone or a clock that is not usable', () => {
    const source = product(body);
    const now = Date.parse('2026-12-21T08:20:00Z');
    for (const zone of ['', 'FLZ17', 'flz173', 'FLC173', 'FLZ173 ']) {
      expect(selectRipCurrentRisk(source, zone, NEW_YORK, now)).toBeNull();
    }
    for (const timeZone of ['', 'local', 'Mars/Base', undefined as unknown as string]) {
      expect(selectRipCurrentRisk(source, 'FLZ173', timeZone, now)).toBeNull();
    }
    expect(selectRipCurrentRisk(source, 'FLZ173', NEW_YORK, NaN)).toBeNull();
    expect(selectRipCurrentRisk(source, 'FLZ173', NEW_YORK, now)?.days).toHaveLength(2);
  });

  it('does not throw on any text', () => {
    const now = Date.parse('2026-12-21T08:20:00Z');
    const whole = fixture('tae').productText;
    const texts = ['', '\n', '$$', '&&', '$$\n$$', 'FLZ114-', 'FLZ114-212200-', '\0', '\uD800', '.'.repeat(200_000), ' '.repeat(200_000)];
    for (let end = 0; end < whole.length; end += 97) texts.push(whole.slice(0, end), whole.slice(end));
    for (const productText of texts) {
      expect(() => selectRipCurrentRisk({ issuanceTime: '2026-12-21T08:08:00Z', productText }, 'FLZ114', NEW_YORK, now)).not.toThrow();
    }
    const missing = { issuanceTime: '2026-12-21T08:08:00Z' } as Product;
    expect(selectRipCurrentRisk(missing, 'FLZ114', NEW_YORK, now)).toBeNull();
  });
});

describe('surf zone forecast: the block', () => {
  /** Only the time stamp is built, because its form follows the host's locale; the rest is literal. */
  function stamp(iso: string, timeZone: string): string {
    const at = DateTime.fromISO(iso, { zone: timeZone });
    return `${at.toLocaleString(DateTime.DATETIME_MED)} ${at.offsetNameShort}`.replace(/[\u202F\u00A0\u2009]/g, ' ');
  }

  function block(name: string, zone: string, timeZone: string, office: string): string {
    const source = fixture(name);
    const risk = selectRipCurrentRisk(source, zone, timeZone, Date.parse(source.issuanceTime) + MINUTE);
    return formatRipCurrentBlock(risk!, office);
  }

  const HEADLINE_CAVEAT =
    'for beaches of the zone, not for one beach. Words such as today or this evening in the headline count from that time. Low does not mean safe: rip currents can still occur, above all near jetties, piers and reefs. A day not listed does not mean low risk. Check the flags and ask the lifeguards. For statements in force use get_alerts.*';
  const CAVEAT =
    'for beaches of the zone, not for one beach. Low does not mean safe: rip currents can still occur, above all near jetties, piers and reefs. A day not listed does not mean low risk. Check the flags and ask the lifeguards. For statements in force use get_alerts.*';

  it('Miami, whole', () => {
    expect(block('mfl', 'FLZ173', NEW_YORK, 'MFL')).toBe(
      '**NWS headline when issued:** HIGH RIP CURRENT RISK IN EFFECT FROM THIS EVENING THROUGH WEDNESDAY EVENING\n\n' +
        '**Rip current risk (NWS Miami, FLZ173):** Monday: High. Tuesday: High.\n\n' +
        `*Issued ${stamp('2026-12-21T08:11:00Z', NEW_YORK)} ${HEADLINE_CAVEAT}`
    );
  });

  it('San Juan with a High in force until the evening, whole', () => {
    expect(block('sju-evening-high', 'PRZ010', PUERTO_RICO, 'SJU')).toBe(
      '**NWS headline when issued:** HIGH RIP CURRENT RISK IN EFFECT UNTIL 6 PM AST THIS EVENING\n\n' +
        '**Rip current risk (NWS San Juan, PRZ010):** Sunday: Moderate. Monday: Low.\n\n' +
        `*Issued ${stamp('2026-12-19T19:38:00Z', PUERTO_RICO)} ${HEADLINE_CAVEAT}`
    );
  });

  it('San Juan with a High in force through the afternoon, whole', () => {
    expect(block('sju-morning-high', 'PRZ012', PUERTO_RICO, 'SJU')).toBe(
      '**NWS headline when issued:** HIGH RIP CURRENT RISK IN EFFECT THROUGH THIS AFTERNOON\n\n' +
        '**Rip current risk (NWS San Juan, PRZ012):** Sunday: Moderate. Monday: Moderate.\n\n' +
        `*Issued ${stamp('2026-12-20T08:05:00Z', PUERTO_RICO)} ${HEADLINE_CAVEAT}`
    );
  });

  it('a text with no rip current headline, whole', () => {
    expect(block('mfl', 'FLZ069', NEW_YORK, 'MFL')).toBe(
      '**Rip current risk (NWS Miami, FLZ069):** Monday: Low. Tuesday: Low.\n\n' +
        `*Issued ${stamp('2026-12-21T08:11:00Z', NEW_YORK)} ${CAVEAT}`
    );
  });

  it('a split form, whole', () => {
    expect(block('tae', 'FLZ114', NEW_YORK, 'TAE')).toBe(
      '**Rip current risk (NWS Tallahassee, FLZ114):** ' +
        'Monday: W Facing Beaches Low, S Facing Beaches Low, State Park Beaches Low. ' +
        'Tuesday: W Facing Beaches Moderate, S Facing Beaches High, State Park Beaches High.\n\n' +
        `*Issued ${stamp('2026-12-21T08:08:00Z', NEW_YORK)} ${CAVEAT}`
    );
  });

  it('prints the caveat under Low alone', () => {
    const source = product(MONDAY_LOW);
    const risk = selectRipCurrentRisk(source, 'FLZ173', NEW_YORK, Date.parse('2026-12-21T08:20:00Z'));
    const [first, second, ...rest] = formatRipCurrentBlock(risk!, 'MFL').split('\n\n');
    expect(first).toBe('**Rip current risk (NWS Miami, FLZ173):** Monday: Low.');
    expect(second.endsWith(CAVEAT)).toBe(true);
    expect(rest).toEqual([]);
  });

  it('names the month of the issue time', () => {
    const source = product(MONDAY_LOW);
    const risk = selectRipCurrentRisk(source, 'FLZ173', NEW_YORK, Date.parse('2026-12-21T08:20:00Z'));
    const april = { ...risk!, issuedAt: '2026-04-03T20:00:00Z', timeZone: 'UTC' };
    expect(formatRipCurrentBlock(april, 'MFL')).toContain('*Issued Apr 3, 2026, 8:00 PM UTC');
  });

  it.each(['\u202F', '\u00A0', '\u2009'])('prints an ordinary space for %j in the time', (space) => {
    const format = vi.spyOn(DateTime.prototype, 'toLocaleString').mockReturnValue(`Dec 21, 2026, 3:11${space}AM`);
    try {
      expect(block('mfl', 'FLZ173', NEW_YORK, 'MFL')).toContain('*Issued Dec 21, 2026, 3:11 AM ');
    } finally {
      format.mockRestore();
    }
  });

  it.each([
    ['box', 'MAZ007', NEW_YORK, 'NWS Boston/Norton,'],
    ['lox', 'CAZ354', LOS_ANGELES, 'NWS Los Angeles/Oxnard,'],
    ['tbw', 'FLZ162', NEW_YORK, 'NWS Tampa Bay Ruskin,'],
    ['gum', 'MPZ003', GUAM, 'NWS Tiyan,'],
    ['sju', 'VIZ002', PUERTO_RICO, 'NWS San Juan,']
  ])('names the office of %s', (name, zone, timeZone, expected) => {
    expect(block(name, zone, timeZone, 'XXX')).toContain(`(${expected} ${zone}):`);
  });

  it.each([
    'National Weather Service # x FL', 'National Weather Service `Miami` FL', 'National Weather Service Miami\u202E FL',
    'National Weather Service [x](y) FL', 'National Weather Service *Miami* FL', `National Weather Service ${'A'.repeat(41)}`,
    'National Weather Service ', 'NATIONAL WEATHER SERVICE MIAMI', ''
  ])('uses the office code for %j', (line) => {
    const source = product(MONDAY_LOW);
    source.productText = source.productText.replace('National Weather Service Miami FL', line);
    // A name below the zone line is not the text's own header.
    source.productText = source.productText.replace('$$', () => 'National Weather Service Elsewhere\n$$');
    const risk = selectRipCurrentRisk(source, 'FLZ173', NEW_YORK, Date.parse('2026-12-21T08:20:00Z'));
    expect(risk?.officeName).toBeNull();
    expect(formatRipCurrentBlock(risk!, 'MFL')).toMatch(/^\*\*Rip current risk \(NWS MFL, FLZ173\):\*\* Monday: Low\.\n\n/);
    expect(formatRipCurrentBlock(risk!, '# x')).toMatch(/^\*\*Rip current risk \(NWS, FLZ173\):\*\* Monday: Low\.\n\n/);
  });
});

describe('the public zone of a point', () => {
  const at = (zone: string, type?: unknown) =>
    publicZoneOf({ properties: { forecastZone: `https://api.weather.gov/zones/forecast/${zone}`, type } });

  it('takes the last path part of a land point, type stated or not', () => {
    expect(at('FLZ173', 'land')).toBe('FLZ173');
    expect(at('FLZ173')).toBe('FLZ173');
    expect(at('MPZ001', 'land')).toBe('MPZ001');
  });

  it('gives nothing for a marine point, by type or by prefix alone', () => {
    expect(at('FLZ173', 'marine')).toBeNull();
    for (const prefix of ['AM', 'AN', 'GM', 'LC', 'LE', 'LH', 'LM', 'LO', 'LS', 'PH', 'PK', 'PM', 'PS', 'PZ', 'SL']) {
      expect(at(`${prefix}Z651`)).toBeNull();
    }
  });

  it('gives nothing for an answer it cannot read', () => {
    for (const zone of ['', 'FLC086', 'FLZ17', 'FLZ173/', 'flz173', 'FLZ173?x']) expect(at(zone)).toBeNull();
    for (const points of ['', null, undefined, [], {}, { properties: null }, { properties: {} }, { properties: { forecastZone: 173 } }]) {
      expect(publicZoneOf(points)).toBeNull();
    }
  });
});

describe('the constants', () => {
  it('are the settled values', () => {
    expect(surf.RIP_CURRENT_MAX_TEXT_BYTES).toBe(262_144);
    expect(surf.RIP_CURRENT_MAX_LINE).toBe(200);
    expect(surf.RIP_CURRENT_MAX_ZONE_LINES).toBe(10);
    expect(surf.RIP_CURRENT_MAX_AGE_MS).toBe(108_000_000);
    expect(surf.RIP_CURRENT_FUTURE_SKEW_MS).toBe(3_600_000);
    expect(surf.RIP_CURRENT_MAX_VALIDITY_MS).toBe(172_800_000);
    expect(surf.RIP_CURRENT_MAX_DAYS_AHEAD).toBe(2);
    expect(surf.RIP_CURRENT_DAY_START_HOUR).toBe(6);
    expect(surf.RIP_CURRENT_MAX_PLACES).toBe(8);
    expect(surf.RIP_CURRENT_MAX_PLACE_LENGTH).toBe(40);
    expect(surf.RIP_CURRENT_MAX_OFFICE_LENGTH).toBe(40);
    expect(surf.RIP_CURRENT_MAX_HEADLINE_LENGTH).toBe(200);
    expect(surf.RIP_CURRENT_MAX_HEADLINE_LINES).toBe(4);
    expect(surf.RIP_CURRENT_MAX_HEADLINES).toBe(3);
    expect(surf.RIP_CURRENT_SECTION_WAIT_MS).toBe(6000);
  });
});
