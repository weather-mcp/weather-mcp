/**
 * `groupCapTranslations` (`src/utils/capTranslations.ts`): a message joins its original only when
 * onset, expires (as instants) and severity agree and the match is the only one on both sides.
 * Every fixture goes through `expectEachOnce`: no message is ever dropped or shown twice.
 */
import { describe, it, expect } from 'vitest';
import type { NationalCapWarning } from '../../src/types/cap.js';
import { groupCapTranslations, type CapTranslationBlock } from '../../src/utils/capTranslations.js';

const ORDER = ['English', 'Haitian Creole', 'Spanish'];

// Every matched field is written out; a test that needs one absent sets it to `undefined` itself (G95).
const BASE = {
  onset: '2026-12-18T12:00:00Z',
  expires: '2026-12-19T12:00:00Z',
  severity: 'Minor',
  urgency: 'Expected',
  certainty: 'Likely',
  sent: '2026-12-18T10:00:00Z',
  event: 'High seas',
  headline: 'Advisory for the example coast',
};

let counter = 0;
function msg(language: string | undefined, over: Partial<NationalCapWarning>): NationalCapWarning {
  counter += 1;
  return {
    identifier: `id-${counter}`,
    references: [],
    areaDesc: [],
    polygons: [],
    countryCode: 'tc',
    editionLanguage: language,
    ...BASE,
    ...over,
  };
}

function expectEachOnce(input: NationalCapWarning[], blocks: CapTranslationBlock[]): void {
  const out = blocks.flatMap((b) => [b.original, ...b.translations]);
  expect(out).toHaveLength(input.length);
  for (const m of input) expect(out.filter((o) => o === m)).toHaveLength(1);
}

function run(input: NationalCapWarning[]): CapTranslationBlock[] {
  const before = JSON.stringify(input);
  const blocks = groupCapTranslations(input, ORDER);
  expectEachOnce(input, blocks);
  expect(JSON.stringify(input)).toBe(before); // input unchanged
  return blocks;
}

function ids(blocks: CapTranslationBlock[]): string[][] {
  return blocks.map((b) => [b.original.identifier, ...b.translations.map((t) => t.identifier)]);
}

function trio(): NationalCapWarning[] {
  return [msg('English', {}), msg('Haitian Creole', { headline: 'Avi', event: 'Mare wo' }), msg('Spanish', { headline: 'Aviso', event: 'Marea alta' })];
}

describe('groupCapTranslations: joins', () => {
  it('gives one block with two translations in language order, whatever the input order', () => {
    const [en, ht, es] = trio();
    const perms = [[en, ht, es], [es, ht, en], [ht, es, en], [es, en, ht], [ht, en, es], [en, es, ht]];
    for (const p of perms) {
      const blocks = run(p);
      expect(blocks).toHaveLength(1);
      expect(blocks[0]?.original).toBe(en);
      expect(blocks[0]?.translations).toEqual([ht, es]);
    }
  });

  it('joins the same instant written with two offsets', () => {
    const en = msg('English', { onset: '2026-12-18T12:00:00Z', expires: '2026-12-19T12:00:00Z' });
    const ht = msg('Haitian Creole', { onset: '2026-12-18T07:00:00-05:00', expires: '2026-12-19T08:00:00-04:00' });
    expect(run([en, ht])).toHaveLength(1);
  });

  it('lets differing urgency, certainty, sent and event not stop a join', () => {
    const en = msg('English', {});
    const ht = msg('Haitian Creole', { urgency: 'Immediate', certainty: 'Observed', sent: '2026-12-18T11:30:00Z', event: 'Mare wo' });
    expect(ids(run([en, ht]))).toEqual([[en.identifier, ht.identifier]]);
  });

  it('uses the Creole message as the original when there is no English one, and Spanish joins it', () => {
    const ht = msg('Haitian Creole', {});
    const es = msg('Spanish', {});
    const blocks = run([es, ht]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.original).toBe(ht);
    expect(blocks[0]?.translations).toEqual([es]);
  });

  it('compares with the original of the block, not with its translations', () => {
    // The Creole message joined English; a Spanish one that agrees with English joins that block too.
    const en = msg('English', {});
    const ht = msg('Haitian Creole', {});
    const es = msg('Spanish', {});
    expect(ids(run([en, ht, es]))).toEqual([[en.identifier, ht.identifier, es.identifier]]);
  });
});

describe('groupCapTranslations: stands alone', () => {
  const cases: Array<[string, Partial<NationalCapWarning>]> = [
    ['another onset', { onset: '2026-12-18T13:00:00Z' }],
    ['another expires', { expires: '2026-12-19T13:00:00Z' }],
    ['another severity', { severity: 'Moderate' }],
    ['an absent onset', { onset: undefined }],
    ['an absent expires', { expires: undefined }],
    ['an unreadable onset', { onset: 'tomorrow' }],
    ['an onset with no offset', { onset: '2026-12-18T12:00:00' }],
    ['an expires with no offset', { expires: '2026-12-19T12:00:00' }],
    ['an absent severity', { severity: undefined }],
    ['an empty severity', { severity: '  ' }],
    ['no headline and no event', { headline: undefined, event: undefined }],
    ['a headline of control characters and no event', { headline: '\u0000\u200B\u202E', event: undefined }],
  ];
  for (const [name, over] of cases) {
    it(`${name} on the translation`, () => {
      const en = msg('English', {});
      const ht = msg('Haitian Creole', over);
      expect(ids(run([en, ht]))).toEqual([[en.identifier], [ht.identifier]]);
    });
  }

  it('does not join when the unreadable value is on the original side', () => {
    for (const over of [{ onset: undefined }, { expires: 'x' }, { severity: undefined }, { onset: '2026-12-18T12:00:00' }]) {
      const en = msg('English', over);
      const ht = msg('Haitian Creole', {});
      expect(ids(run([en, ht]))).toEqual([[en.identifier], [ht.identifier]]);
    }
  });

  it('does not join when the value is unreadable on both sides', () => {
    const en = msg('English', { onset: undefined });
    const ht = msg('Haitian Creole', { onset: undefined });
    expect(ids(run([en, ht]))).toHaveLength(2);
    const en2 = msg('English', { severity: undefined });
    const ht2 = msg('Haitian Creole', { severity: undefined });
    expect(ids(run([en2, ht2]))).toHaveLength(2);
  });

  it('refuses 2026-11-31 as 2026-12-01 (G272)', () => {
    const en = msg('English', { onset: '2026-12-01T00:10:00Z' });
    const ht = msg('Haitian Creole', { onset: '2026-11-31T00:10:00Z' });
    expect(ids(run([en, ht]))).toEqual([[en.identifier], [ht.identifier]]);
    expect(ids(run([ht, en]))).toHaveLength(2);
  });

  it('joins a translation whose headline is empty after cleaning but whose event has text', () => {
    const en = msg('English', {});
    const ht = msg('Haitian Creole', { headline: '\u0000', event: 'Mare wo' });
    expect(run([en, ht])).toHaveLength(1);
  });

  it('keeps a message with no edition, or one outside the order, as its own block, last', () => {
    const none = msg(undefined, {});
    const other = msg('French', {});
    const en = msg('English', {});
    const ht = msg('Haitian Creole', {});
    const blocks = run([none, other, ht, en]);
    expect(ids(blocks)).toEqual([[en.identifier, ht.identifier], [none.identifier], [other.identifier]]);
  });
});

describe('groupCapTranslations: ambiguity', () => {
  it('shows three blocks for two English messages with equal values and one Creole', () => {
    const e1 = msg('English', {});
    const e2 = msg('English', {});
    const ht = msg('Haitian Creole', {});
    for (const input of [[e1, e2, ht], [ht, e2, e1]]) {
      const blocks = run(input);
      expect(blocks).toHaveLength(3);
      expect(blocks.every((b) => b.translations.length === 0)).toBe(true);
    }
  });

  it('shows three blocks for one English message and two Creole with equal values', () => {
    const en = msg('English', {});
    const h1 = msg('Haitian Creole', {});
    const h2 = msg('Haitian Creole', {});
    for (const input of [[en, h1, h2], [h2, en, h1]]) {
      const blocks = run(input);
      expect(blocks).toHaveLength(3);
      expect(blocks.every((b) => b.translations.length === 0)).toBe(true);
    }
  });

  it('keeps the input order of messages inside one language', () => {
    const h1 = msg('Haitian Creole', { onset: '2026-12-18T01:00:00Z' });
    const h2 = msg('Haitian Creole', { onset: '2026-12-18T02:00:00Z' });
    expect(run([h2, h1]).map((b) => b.original)).toEqual([h2, h1]);
  });

  it('does not let a translation-only language match when two blocks of earlier languages fit', () => {
    // Two English with equal values: Creole stands alone, and Spanish then sees three fitting blocks.
    const e1 = msg('English', {});
    const e2 = msg('English', {});
    const ht = msg('Haitian Creole', {});
    const es = msg('Spanish', {});
    expect(run([e1, e2, ht, es])).toHaveLength(4);
  });

  it('refuses a headline-less message of the same language as an ambiguity', () => {
    // The second Creole message cannot join, but it still makes the first one's match unsafe.
    const en = msg('English', {});
    const h1 = msg('Haitian Creole', {});
    const h2 = msg('Haitian Creole', { headline: undefined, event: undefined });
    expect(run([en, h1, h2])).toHaveLength(3);
  });

  it('counts a block whose original has no headline as a candidate', () => {
    const e1 = msg('English', { headline: undefined, event: undefined });
    const e2 = msg('English', {});
    const ht = msg('Haitian Creole', {});
    expect(run([e1, e2, ht])).toHaveLength(3);
  });

  it('joins two unrelated warnings each to its own original', () => {
    const e1 = msg('English', { onset: '2026-12-18T01:00:00Z', headline: 'Wind' });
    const e2 = msg('English', { onset: '2026-12-18T02:00:00Z', headline: 'Surf' });
    const h1 = msg('Haitian Creole', { onset: '2026-12-18T02:00:00Z', headline: 'Sirf' });
    const h2 = msg('Haitian Creole', { onset: '2026-12-18T01:00:00Z', headline: 'Van' });
    expect(ids(run([e1, e2, h1, h2]))).toEqual([
      [e1.identifier, h2.identifier],
      [e2.identifier, h1.identifier],
    ]);
  });

  it('returns an empty list for no messages and does not change a repeated language order', () => {
    expect(groupCapTranslations([], ORDER)).toEqual([]);
    const en = msg('English', {});
    expect(groupCapTranslations([en], ['English', 'English'])).toHaveLength(1);
  });
});
