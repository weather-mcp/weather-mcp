/**
 * When two national CAP records with one `sender`, `identifier`, `sent` triple are one warning
 * (`capMessageSignature`), and what the merged record carries (`mergeCapCopies`), both in
 * `src/utils/capActiveFilter.ts`. Pure, no mocks, no network.
 *
 * SMN Argentina gives one triple to different warnings of a batch, and also lists one warning twice
 * with different `references`. So the text and the lifecycle fields decide, and the merge joins the
 * references. A wrong "one warning" hides a warning; a wrong "two" shows one twice.
 *
 * The last part is the lifecycle filter: a reference that fits records of different text retires none
 * of them. Each row that keeps a record has a control in which the same reference does retire.
 */

import { describe, it, expect } from 'vitest';
import {
  capMessageSignature,
  capTextSignature,
  collapseEqualCapCopies,
  filterCapLifecycle,
  mergeCapCopies
} from '../../src/utils/capActiveFilter.js';
import type { CapReference } from '../../src/utils/capActiveFilter.js';
import { filterActiveCapWarnings } from '../../src/utils/capParse.js';
import { filterActiveWarnings } from '../../src/services/meteoalarm.js';
import type { NationalCapWarning } from '../../src/types/cap.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';

type Ring = Array<[number, number]>;

const SENDER = 'smn@example.org';
const SENT = '2026-12-19T21:31:14-03:00';
const RING_A: Ring = [[-40, -70], [-40, -66], [-44, -66], [-40, -70]];
const RING_B: Ring = [[-30, -60], [-30, -56], [-34, -56], [-30, -60]];
const URL_1 = 'https://example.org/poligono-1.xml';
const URL_2 = 'https://example.org/poligono-2.xml';

/** Every compared field is present. An absent field is an explicit `undefined` override (G95). */
function makeWarning(overrides: Partial<NationalCapWarning>): NationalCapWarning {
  return {
    identifier: 'MSG-1',
    sender: SENDER,
    sent: SENT,
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    referenceIdentities: [],
    event: 'Viento',
    headline: 'Viento en Patagonia',
    description: 'Ráfagas de más de 90 km/h.',
    instruction: 'Asegurá los objetos sueltos.',
    severity: 'Moderate',
    urgency: 'Future',
    certainty: 'Likely',
    language: 'es-AR',
    onset: '2026-12-20T00:00:00-03:00',
    effective: '2026-12-19T21:31:14-03:00',
    expires: '2099-01-01T00:00:00Z',
    responseType: ['Prepare'],
    senderName: 'Servicio',
    web: 'https://example.org/aviso',
    areaDesc: ['Patagonia'],
    polygons: [RING_A],
    countryCode: 'ar',
    ...overrides
  };
}

/** The pair of functions national CAP uses together. */
function collapse(...warnings: NationalCapWarning[]): NationalCapWarning[] {
  return collapseEqualCapCopies(warnings, mergeCapCopies, capMessageSignature);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

const TEXT_FIELDS: Array<[keyof NationalCapWarning, Partial<NationalCapWarning>]> = [
  ['event', { event: 'Lluvias' }],
  ['headline', { headline: 'Viento en la Cordillera' }],
  ['description', { description: 'Ráfagas de más de 80 km/h.' }],
  ['instruction', { instruction: 'Evitá salir.' }],
  ['severity', { severity: 'Severe' }],
  ['urgency', { urgency: 'Immediate' }],
  ['certainty', { certainty: 'Observed' }],
  ['language', { language: 'en' }]
];

const OTHER_FIELDS: Array<[keyof NationalCapWarning, Partial<NationalCapWarning>]> = [
  ['onset', { onset: '2026-12-21T00:00:00-03:00' }],
  ['effective', { effective: '2026-12-20T09:00:00-03:00' }],
  ['expires', { expires: '2020-01-01T00:00:00Z' }],
  ['status', { status: 'Test' }],
  ['msgType', { msgType: 'Cancel' }],
  ['responseType', { responseType: ['AllClear'] }]
];

describe('capMessageSignature: a difference in one compared field keeps two warnings', () => {
  for (const [field, difference] of [...TEXT_FIELDS, ...OTHER_FIELDS]) {
    it(`${field}: another value, and present against absent`, () => {
      const first = makeWarning({});
      for (const second of [makeWarning(difference), makeWarning({ [field]: undefined })]) {
        for (const pair of [[first, second], [second, first]]) {
          const out = collapse(...pair);
          expect(out).toHaveLength(2);
          expect(out[0]).toBe(pair[0]);
          expect(out[1]).toBe(pair[1]);
        }
      }
    });
  }

  it('compares exactly: case and an extra space are differences', () => {
    const first = makeWarning({});
    expect(collapse(first, makeWarning({ event: 'VIENTO' }))).toHaveLength(2);
    expect(collapse(first, makeWarning({ event: 'Viento ' }))).toHaveLength(2);
  });

  it('a field that is absent from both copies does not keep them apart', () => {
    const absent = { headline: undefined, onset: undefined, effective: undefined, responseType: undefined };
    expect(collapse(makeWarning(absent), makeWarning(absent))).toHaveLength(1);
  });
});

describe('capMessageSignature: a difference in a field it leaves out still gives one warning', () => {
  it('references, senderName and web: one warning with the first copy\'s senderName and web', () => {
    const first = makeWarning({});
    const second = makeWarning({
      references: ['OLD-1'],
      referenceIdentities: [{ sender: SENDER, identifier: 'OLD-1', sent: SENT }],
      senderName: 'Servicio Ã',
      web: 'https://example.org/otro'
    });
    for (const [a, b] of [[first, second], [second, first]]) {
      const out = collapse(a, b);
      expect(out).toHaveLength(1);
      expect(out[0].senderName).toBe(a.senderName);
      expect(out[0].web).toBe(a.web);
      expect(out[0].references).toEqual(['OLD-1']);
    }
  });

  it('different areas: one warning with both', () => {
    const out = collapse(makeWarning({}), makeWarning({ areaDesc: ['Litoral'], polygons: [RING_B] }));
    expect(out).toHaveLength(1);
    expect(out[0].areaDesc).toEqual(['Patagonia', 'Litoral']);
    expect(out[0].polygons).toEqual([RING_A, RING_B]);
  });
});

describe('collapseEqualCapCopies: two equal copies and a different warning with the same triple', () => {
  const copy1 = makeWarning({ references: ['old-1'], referenceIdentities: [{ identifier: 'old-1' }] });
  const copy2 = makeWarning({ references: ['old-2'], referenceIdentities: [{ identifier: 'old-2' }] });
  const other = makeWarning({ event: 'Otro aviso', polygons: [RING_B] });

  for (const [label, input, copyAt] of [
    ['before', [other, copy1, copy2], 1],
    ['between', [copy1, other, copy2], 0],
    ['after', [copy1, copy2, other], 0]
  ] as Array<[string, NationalCapWarning[], number]>) {
    it(`the different one ${label}: the copies are one record at the first copy's position, the other is untouched`, () => {
      const out = collapse(...input);
      expect(out).toHaveLength(2);
      expect(out[copyAt].references).toEqual(['old-1', 'old-2']);
      expect(out[1 - copyAt]).toBe(other);
    });
  }

  it('a record with no full triple is never merged', () => {
    const noSent = makeWarning({ sent: undefined });
    expect(collapse(noSent, { ...noSent })).toHaveLength(2);
  });
});

describe('capMessageSignature: a copy with no drawn area', () => {
  const mapped = makeWarning({});
  const areaOnly = makeWarning({ polygons: [] });

  it('stays apart from a mapped copy, in both orders', () => {
    expect(collapse(mapped, areaOnly)).toEqual([mapped, areaOnly]);
    expect(collapse(areaOnly, mapped)).toEqual([areaOnly, mapped]);
  });

  it('merges with another copy that has none', () => {
    const out = collapse(areaOnly, makeWarning({ polygons: [], areaDesc: ['Cordillera'] }));
    expect(out).toHaveLength(1);
    expect(out[0].areaDesc).toEqual(['Patagonia', 'Cordillera']);
    expect(out[0].polygonUnavailable).toBeUndefined();
  });

  it('is not a copy whose polygons failed to parse: that one merges and its flag stays', () => {
    const unread = makeWarning({ polygons: [], polygonUnavailable: true });
    for (const pair of [[mapped, unread], [unread, mapped]]) {
      const out = collapse(...pair);
      expect(out).toHaveLength(1);
      expect(out[0].polygons).toEqual([RING_A]);
      expect(out[0].polygonUnavailable).toBe(true);
    }
  });
});

describe('capTextSignature', () => {
  for (const [field, difference] of TEXT_FIELDS) {
    it(`reads ${field}`, () => {
      expect(capTextSignature(makeWarning(difference))).not.toBe(capTextSignature(makeWarning({})));
    });
  }

  it('reads no time, no lifecycle field and no area', () => {
    const base = capTextSignature(makeWarning({}));
    for (const [, difference] of OTHER_FIELDS) {
      expect(capTextSignature(makeWarning(difference))).toBe(base);
    }
    expect(capTextSignature(makeWarning({ polygons: [], areaDesc: [], references: ['OLD-1'] }))).toBe(base);
  });
});

describe('mergeCapCopies: joined references', () => {
  const identity = (identifier: string) => ({ sender: SENDER, identifier, sent: SENT });
  const naming = (...identifiers: string[]): NationalCapWarning =>
    makeWarning({ references: identifiers, referenceIdentities: identifiers.map(identity) });

  it('disjoint lists: both, the first copy\'s first', () => {
    const merged = mergeCapCopies(naming('OLD-2'), naming('OLD-1', 'OLD-3'));
    expect(merged.references).toEqual(['OLD-2', 'OLD-1', 'OLD-3']);
    expect(merged.referenceIdentities).toEqual(['OLD-2', 'OLD-1', 'OLD-3'].map(identity));
  });

  it('overlapping lists: an exact duplicate is dropped', () => {
    const merged = mergeCapCopies(naming('OLD-1', 'OLD-2'), naming('OLD-2', 'OLD-3'));
    expect(merged.references).toEqual(['OLD-1', 'OLD-2', 'OLD-3']);
    expect(merged.referenceIdentities).toEqual(['OLD-1', 'OLD-2', 'OLD-3'].map(identity));
  });

  it('one identifier with another sender or sent names another message, so both stay', () => {
    const later = { ...identity('OLD-1'), sent: '2026-12-18T00:00:00-03:00' };
    const other = { ...identity('OLD-1'), sender: 'other@example.org' };
    const merged = mergeCapCopies(
      naming('OLD-1'),
      makeWarning({ references: ['OLD-1'], referenceIdentities: [later, other] })
    );
    expect(merged.references).toEqual(['OLD-1']);
    expect(merged.referenceIdentities).toEqual([identity('OLD-1'), later, other]);
  });

  it('a copy without referenceIdentities gives its bare references', () => {
    const bare = makeWarning({ references: ['OLD-9'], referenceIdentities: undefined });
    expect(mergeCapCopies(bare, naming('OLD-1')).referenceIdentities).toEqual([
      { identifier: 'OLD-9' },
      identity('OLD-1')
    ]);
    expect(mergeCapCopies(naming('OLD-1'), bare).referenceIdentities).toEqual([
      identity('OLD-1'),
      { identifier: 'OLD-9' }
    ]);
  });

  it('neither copy has referenceIdentities: the key stays absent', () => {
    const bare = (identifier: string): NationalCapWarning => {
      const warning = makeWarning({ references: [identifier] });
      delete warning.referenceIdentities;
      return warning;
    };
    const merged = mergeCapCopies(bare('OLD-1'), bare('OLD-2'));
    expect(merged.references).toEqual(['OLD-1', 'OLD-2']);
    expect('referenceIdentities' in merged).toBe(false);
  });

  it('three copies: the references of all', () => {
    const out = collapse(naming('OLD-1'), naming('OLD-2'), naming('OLD-3'));
    expect(out).toHaveLength(1);
    expect(out[0].references).toEqual(['OLD-1', 'OLD-2', 'OLD-3']);
  });
});

describe('mergeCapCopies: further texts of a message marked as a test', () => {
  const A = { headline: 'A' };
  const B = { headline: 'B' };
  const holding = (...furtherTexts: Array<typeof A>): NationalCapWarning =>
    deepFreeze(makeWarning({ status: 'Test', ...(furtherTexts.length > 0 && { furtherTexts }) }));

  it.each([
    ['only the first copy', holding(A), holding(), [A]],
    ['only the second copy', holding(), holding(B), [B]],
    ['both copies', holding(A), holding(B), [A, B]]
  ])('keeps those of %s', (_name, first, second, expected) => {
    expect(mergeCapCopies(first, second).furtherTexts).toEqual(expected);
  });

  it('adds no field when neither copy has one', () => {
    expect(mergeCapCopies(holding(), holding())).not.toHaveProperty('furtherTexts');
  });
});

describe('mergeCapCopies: linked polygons', () => {
  const loaded = (url: string, ring: Ring): NationalCapWarning =>
    makeWarning({ linkedPolygonUrl: url, polygons: [ring] });
  const waiting = (url: string): NationalCapWarning => makeWarning({ linkedPolygonUrl: url, polygons: [] });

  it('different URLs and one copy still waiting: the merged area is partial, so it is flagged', () => {
    for (const pair of [
      [loaded(URL_1, RING_A), waiting(URL_2)],
      [waiting(URL_2), loaded(URL_1, RING_A)]
    ]) {
      const out = collapse(...pair);
      expect(out).toHaveLength(1);
      expect(out[0].polygons).toEqual([RING_A]);
      expect(out[0].polygonUnavailable).toBe(true);
    }
  });

  it('different URLs, both loaded: both rings and no flag', () => {
    const out = collapse(loaded(URL_1, RING_A), loaded(URL_2, RING_B));
    expect(out).toHaveLength(1);
    expect(out[0].polygons).toEqual([RING_A, RING_B]);
    expect(out[0].polygonUnavailable).toBeUndefined();
  });

  it('the same URL: no flag, also while one copy waits', () => {
    for (const pair of [
      [loaded(URL_1, RING_A), waiting(URL_1)],
      [waiting(URL_1), waiting(URL_1)]
    ]) {
      const out = collapse(...pair);
      expect(out).toHaveLength(1);
      expect(out[0].polygonUnavailable).toBeUndefined();
    }
  });
});

it('mergeCapCopies changes neither input', () => {
  const first = deepFreeze(makeWarning({ references: ['OLD-1'], linkedPolygonUrl: URL_1 }));
  const second = deepFreeze(
    makeWarning({ references: ['OLD-2'], linkedPolygonUrl: URL_2, polygons: [], areaDesc: ['Litoral'] })
  );
  const before = structuredClone([first, second]);

  const merged = mergeCapCopies(first, second);

  expect(merged.references).toEqual(['OLD-1', 'OLD-2']);
  expect(merged.polygonUnavailable).toBe(true);
  expect([first, second]).toEqual(before);
});

const NOW = new Date('2026-12-20T06:25:00Z');

const REFERENCE_FORMS: Array<[string, (identifier: string) => CapReference]> = [
  ['a full triple', identifier => ({ sender: SENDER, identifier, sent: SENT })],
  ['a bare identifier', identifier => ({ identifier })]
];

for (const msgType of ['Cancel', 'Update']) {
  for (const [form, referenceTo] of REFERENCE_FORMS) {
    describe(`filterActiveCapWarnings: ${msgType} with ${form}`, () => {
      /** The message that names `identifiers`. It is in force, and its own text differs from its targets'. */
      const naming = (...identifiers: string[]): NationalCapWarning =>
        makeWarning({
          identifier: 'MSG-NEW',
          msgType,
          event: 'Fin de aviso',
          references: identifiers,
          referenceIdentities: identifiers.map(referenceTo)
        });

      /** The records of `targets` still active beside `holder`, whichever side of them it is listed on. */
      const remaining = (holder: NationalCapWarning, targets: NationalCapWarning[]): NationalCapWarning[] => {
        const after = filterActiveCapWarnings([...targets, holder], NOW).filter(w => w !== holder);
        const before = filterActiveCapWarnings([holder, ...targets], NOW).filter(w => w !== holder);
        expect(before).toEqual(after);
        return after;
      };

      const wind = makeWarning({});
      const rain = makeWarning({ event: 'Lluvias' });

      it('two records with different text both stay', () => {
        expect(remaining(naming('MSG-1'), [wind, rain])).toEqual([wind, rain]);
      });

      for (const [difference, copy] of [
        ['nothing', makeWarning({})],
        ['expires', makeWarning({ expires: '2098-01-01T00:00:00Z' })],
        ['references', makeWarning({ references: ['OLD-1'], referenceIdentities: [{ identifier: 'OLD-1' }] })]
      ] as Array<[string, NationalCapWarning]>) {
        it(`two records with equal text that differ in ${difference} are both retired`, () => {
          expect(remaining(naming('MSG-1'), [wind, copy])).toEqual([]);
        });
      }

      it('two equal copies beside a different record: all stay, in the raw and in the merged list', () => {
        const raw = [wind, makeWarning({}), rain];
        expect(remaining(naming('MSG-1'), raw)).toEqual(raw);
        const merged = [mergeCapCopies(raw[0], raw[1]), rain];
        expect(remaining(naming('MSG-1'), merged)).toEqual(merged);
      });

      it('two equal copies alone: retired in the raw and in the merged list', () => {
        const raw = [wind, makeWarning({})];
        expect(remaining(naming('MSG-1'), raw)).toEqual([]);
        expect(collapse(...raw)).toHaveLength(1);
        expect(remaining(naming('MSG-1'), collapse(...raw))).toEqual([]);
      });

      it('the different record is out of force: it still counts, so the live one stays', () => {
        for (const outOfForce of [{ expires: '2026-12-20T06:00:00Z' }, { status: 'Test' }]) {
          expect(remaining(naming('MSG-1'), [wind, makeWarning({ event: 'Lluvias', ...outOfForce })])).toEqual([wind]);
        }
      });

      it('another message in the same reference list, with one text, is still retired', () => {
        const single = makeWarning({ identifier: 'MSG-2', event: 'Nevadas' });
        expect(remaining(naming('MSG-1', 'MSG-2'), [wind, rain, single])).toEqual([wind, rain]);
      });

      it('without textOf, two records with different text are both retired', () => {
        const holder = naming('MSG-1');
        expect(filterCapLifecycle([wind, rain, holder], NOW).filter(w => w !== holder)).toEqual([]);
        expect(filterCapLifecycle([wind, rain, holder], NOW, capTextSignature)).toContain(rain);
      });
    });
  }
}

describe('filterActiveWarnings (MeteoAlarm): a Cancel ends every entry of the message it names', () => {
  const entry = (overrides: Partial<MeteoAlarmWarning>): MeteoAlarmWarning => ({
    identifier: 'MSG-1',
    sender: SENDER,
    sent: SENT,
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    referenceIdentities: [],
    event: 'Yellow wind warning',
    expires: '2099-01-01T00:00:00Z',
    areaDesc: ['North'],
    ...overrides
  });
  const entries = [entry({}), entry({ event: 'Orange wind warning', areaDesc: ['South'] })];

  for (const [form, referenceTo] of REFERENCE_FORMS) {
    it(`two entries with different text are both retired by ${form}`, () => {
      const cancel = entry({
        identifier: 'MSG-NEW',
        msgType: 'Cancel',
        references: ['MSG-1'],
        referenceIdentities: [referenceTo('MSG-1')]
      });
      expect(filterActiveWarnings(entries, NOW)).toEqual(entries);
      expect(filterActiveWarnings([...entries, cancel], NOW)).toEqual([]);
    });
  }
});
