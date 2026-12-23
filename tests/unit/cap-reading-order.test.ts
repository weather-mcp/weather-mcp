/**
 * The order in which one refresh reads a national CAP index (`src/utils/capReadingOrder.ts`).
 * Expected positions are written out, never computed here. A link such as `a1` stands for "series a,
 * number 1".
 */

import { describe, it, expect } from 'vitest';
import { seriesReadingOrder } from '../../src/utils/capReadingOrder.js';

const CAP = 'https://ssl.smn.gob.ar/feeds/CAP';
const PATAGONIA = `${CAP}/xml_generados/CAP_20261223124525_Tormenta_Patagonia_alertas_alertas_30.xml`;
const PATAGONIA_NEXT = `${CAP}/xml_generados/CAP_20261223124531_Tormenta_Patagonia_alertas_alertas_7.xml`;
const LLANURA = `${CAP}/xml_generados/CAP_20261223124524_Tormenta_Llanura_alertas_alertas_30.xml`;

describe('seriesReadingOrder', () => {
  it.each<[string, string[], number[]]>([
    ['nothing', [], []],
    ['one link', ['a1'], [0]],
    ['one series, in index order whatever the numbers are', ['a9', 'a1', 'a5'], [0, 1, 2]],
    ['uneven series, one of each in turn', ['a1', 'a2', 'a3', 'b1', 'b2', 'c1'], [0, 3, 5, 1, 4, 2]],
    ['series in the order of their first link', ['b1', 'a1', 'a2', 'b2'], [0, 1, 3, 2]],
    ['a series already in turn', ['b1', 'a1', 'b2', 'a2', 'b3', 'a3'], [0, 1, 2, 3, 4, 5]],
    ['equal links, each kept', ['a1', 'a1', 'b1'], [0, 2, 1]],
    ['a series of one at the end', ['a1', 'a2', 'a3', 'z1'], [0, 3, 1, 2]]
  ])('%s', (_label, links, expected) => {
    expect(seriesReadingOrder(links)).toEqual(expected);
  });

  it('no product goes first by name: heat last in the index is second in each turn', () => {
    const storm = (n: number): string => `${CAP}/xml_generados/CAP_1_Tormenta_Patagonia_${n}.xml`;
    const heat = (n: number): string => `http://www3.smn.gob.ar/feeds/CAP/oladecalor/${n}_cap_es.xml`;
    expect(seriesReadingOrder([storm(1), storm(2), storm(3), heat(1), heat(2), heat(3)])).toEqual([0, 3, 1, 4, 2, 5]);
    const notice = (n: number): string => `${CAP}/avisocortoplazo/2026_12_21_${n}_cap_es.xml`;
    expect(seriesReadingOrder([storm(1), storm(2), notice(1), notice(2), heat(1), heat(2)])).toEqual([0, 2, 4, 1, 3, 5]);
  });

  it.each<[string, string, string, boolean]>([
    ['two storms of one region, every number different', PATAGONIA, PATAGONIA_NEXT, true],
    ['storms of two regions', PATAGONIA, LLANURA, false],
    ['two short notices', `${CAP}/avisocortoplazo/2026_12_22_1254_cap_es.xml`, `${CAP}/avisocortoplazo/2026_12_22_1301_cap_es.xml`, true],
    ['numbers with a different count of digits', `${CAP}/oladecalor/9_cap_es.xml`, `${CAP}/oladecalor/87148_cap_es.xml`, true],
    ['one product on two hosts', 'http://www3.smn.gob.ar/feeds/CAP/oladecalor/1_cap_es.xml', 'http://forms.smn.gob.ar/feeds/CAP/oladecalor/2_cap_es.xml', false]
  ])('one series or two: %s', (_label, first, second, oneSeries) => {
    // `z` is a series of its own: it comes before the second link only when the two are one series.
    expect(seriesReadingOrder([first, second, 'z'])).toEqual(oneSeries ? [0, 2, 1] : [0, 1, 2]);
  });

  it('takes any text as a link', () => {
    const links = ['__proto__', 'constructor', '', '%', 'not a url', '__proto__', '', 'toString'];
    expect(seriesReadingOrder(links)).toEqual([0, 1, 2, 3, 4, 7, 5, 6]);
  });

  it.each([1, 9, 600])('holds each of 600 positions once, in %i series', count => {
    // Uneven: series k takes the links whose number has k as its remainder, and series 0 the first 100 too.
    const name = (i: number): string => 'x'.repeat(i < 100 && count === 9 ? 1 : (i % count) + 1);
    const order = seriesReadingOrder(Array.from({ length: 600 }, (_, i) => `${name(i)}/${i}`));
    expect([...order].sort((a, b) => a - b)).toEqual(Array.from({ length: 600 }, (_, i) => i));
  });
});
