import { describe, it, expect } from 'vitest';
import {
  NWS_GENERIC_EVENTS,
  NWS_HAZARD_EXCERPT_MAX_CHARS,
  isNwsGenericEvent,
  firstSentenceExcerpt,
  nwsGenericHazardLine,
} from '../../src/utils/nwsGenericAlert.js';

const SWS = 'Special Weather Statement';
const PENDLETON =
  'Fog is beginning to push south along Oregon Highway 11 per traffic\ncameras, with satellite also showing areas of fog slowly pushing\nsouth from the Oregon and Washington state border. Fog will\ncontinue to impact these areas over the next few hours.';
const KEESLER =
  'Visibilities at Keesler AFB, Gulfport-Biloxi International Airport\nand Bay St. Louis remain limited this afternoon at or below 3\nmiles at times. Although there has been some modest improvement.';
const cps = (s: string): number => Array.from(s).length;
const hasUnsafe = (s: string): boolean => /[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁠-⁩﻿]/.test(s);

describe('isNwsGenericEvent', () => {
  it.each([...NWS_GENERIC_EVENTS])('%s is generic', (e) => {
    expect(isNwsGenericEvent(e)).toBe(true);
  });
  it('lists exactly six', () => {
    expect(NWS_GENERIC_EVENTS.size).toBe(6);
  });
  it.each([
    'Flood Statement',
    'Rip Current Statement',
    'Coastal Flood Statement',
    'Dense Fog Advisory',
    'special weather statement',
    '',
  ])('%j is not generic', (e) => {
    expect(isNwsGenericEvent(e)).toBe(false);
  });
  it('trims through singleLineText', () => {
    expect(isNwsGenericEvent('Special Weather Statement ')).toBe(true);
  });
  it('rejects non-strings', () => {
    expect(isNwsGenericEvent(undefined)).toBe(false);
    expect(isNwsGenericEvent(42)).toBe(false);
  });
});

describe('nwsGenericHazardLine headline', () => {
  it('keeps upper case', () => {
    expect(nwsGenericHazardLine(SWS, { NWSheadline: ['A SHOWER WILL IMPACT CENTRAL SMITH COUNTY UNTIL 130 PM CST'] }, 'x.')).toBe(
      '**Hazard:** A SHOWER WILL IMPACT CENTRAL SMITH COUNTY UNTIL 130 PM CST',
    );
  });
  it('keeps mixed case', () => {
    expect(nwsGenericHazardLine(SWS, { NWSheadline: ['Fog Expected to Continue into Tonight'] }, 'x.')).toBe(
      '**Hazard:** Fog Expected to Continue into Tonight',
    );
  });
  it.each([
    ['absent', undefined],
    ['null', null],
    ['array', ['NWSheadline']],
    ['string', 'NWSheadline'],
    ['key absent', {}],
    ['null value', { NWSheadline: null }],
    ['string value', { NWSheadline: 'X' }],
    ['empty array', { NWSheadline: [] }],
    ['number element', { NWSheadline: [42] }],
    ['blank element', { NWSheadline: ['   '] }],
    ['bidi-only element', { NWSheadline: ['‮'] }],
  ])('falls to the excerpt when parameters are %s', (_n, p) => {
    expect(nwsGenericHazardLine(SWS, p, 'Fog is here. More.')).toBe('**From the description:** Fog is here.');
    expect(nwsGenericHazardLine(SWS, p, undefined)).toBeUndefined();
  });
  it('does not read an inherited NWSheadline', () => {
    const p = Object.create({ NWSheadline: ['X'] }) as unknown;
    expect(nwsGenericHazardLine(SWS, p, 'Fog.')).toBe('**From the description:** Fog.');
  });
  it('returns undefined for a non-generic event', () => {
    expect(nwsGenericHazardLine('Dense Fog Advisory', { NWSheadline: ['X'] }, 'Fog.')).toBeUndefined();
  });
});

describe('firstSentenceExcerpt', () => {
  it('Pendleton: 182 code points, not cut', () => {
    const out = firstSentenceExcerpt(PENDLETON);
    expect(out).toBe(
      'Fog is beginning to push south along Oregon Highway 11 per traffic cameras, with satellite also showing areas of fog slowly pushing south from the Oregon and Washington state border.',
    );
    expect(cps(out as string)).toBe(182);
  });
  it('Keesler: St. does not end the sentence', () => {
    expect(firstSentenceExcerpt(KEESLER)).toBe(
      'Visibilities at Keesler AFB, Gulfport-Biloxi International Airport and Bay St. Louis remain limited this afternoon at or below 3 miles at times.',
    );
  });
  it('ellipsis lead ends at the dots before the space', () => {
    expect(firstSentenceExcerpt('...DENSE FOG THIS MORNING... Visibility near zero.')).toBe('...DENSE FOG THIS MORNING...');
  });
  it('handles U.S. and Hwy.', () => {
    expect(firstSentenceExcerpt('Fog on U.S. 20 and Hwy. 11 today. Next.')).toBe('Fog on U.S. 20 and Hwy. 11 today.');
  });
  it('no terminator keeps the whole text', () => {
    expect(firstSentenceExcerpt('Fog\nand more fog')).toBe('Fog and more fog');
  });
  it('ends at ! and ?', () => {
    expect(firstSentenceExcerpt('Take cover! Now.')).toBe('Take cover!');
    expect(firstSentenceExcerpt('Is it fog? Yes.')).toBe('Is it fog?');
  });
  it('whitespace, controls and non-strings give undefined', () => {
    expect(firstSentenceExcerpt('  \n\t ')).toBeUndefined();
    expect(firstSentenceExcerpt('​‮')).toBeUndefined();
    expect(firstSentenceExcerpt(null)).toBeUndefined();
    expect(firstSentenceExcerpt(5)).toBeUndefined();
  });
});

describe('excerpt bound', () => {
  it('cuts 300 code points to 200 plus an ellipsis', () => {
    const out = firstSentenceExcerpt('a'.repeat(300)) as string;
    expect(out).toBe(`${'a'.repeat(200)}…`);
    expect(NWS_HAZARD_EXCERPT_MAX_CHARS).toBe(200);
  });
  it('does not cut exactly 200', () => {
    const s = 'b'.repeat(199) + '.';
    expect(firstSentenceExcerpt(s)).toBe(s);
  });
  it('trims trailing space before the ellipsis', () => {
    const s = `${'a'.repeat(199)} ${'b'.repeat(50)}`;
    expect(firstSentenceExcerpt(s)).toBe(`${'a'.repeat(199)}…`);
  });
  it('cuts astral text by code points, not UTF-16 units or bytes (G81)', () => {
    const input = '🌫'.repeat(250);
    expect(input.length).not.toBe(cps(input));
    expect(Buffer.byteLength(input, 'utf8')).not.toBe(cps(input));
    const out = firstSentenceExcerpt(input) as string;
    expect(cps(out)).toBe(201);
    expect(out).toBe(`${'🌫'.repeat(200)}…`);
    expect(out.length).not.toBe(cps(out));
    expect(Buffer.byteLength(out, 'utf8')).not.toBe(cps(out));
  });
});

describe('containment (G116)', () => {
  const hostile = 'Line\n# Heading\r\n- item\n```\nfence‮​zw `tick` **bold**.';
  it('headline renders on one line, backticks and ** kept', () => {
    const line = nwsGenericHazardLine(SWS, { NWSheadline: [hostile] }, 'x.') as string;
    expect(line).toMatch(/^\*\*Hazard:\*\* /);
    expect(line).not.toMatch(/[\r\n]/);
    expect(hasUnsafe(line)).toBe(false);
    expect(line).toContain('`tick`');
    expect(line).toContain('**bold**');
    expect(line).toContain('```');
  });
  it('excerpt renders on one line, backticks and ** kept', () => {
    const line = nwsGenericHazardLine(SWS, undefined, hostile) as string;
    expect(line).toMatch(/^\*\*From the description:\*\* /);
    expect(line).not.toMatch(/[\r\n]/);
    expect(hasUnsafe(line)).toBe(false);
    expect(line).toContain('**bold**');
  });
});
