/**
 * Unit tests for `src/utils/eaFloodWarnings.ts` — the pure parse, filter, order and render module
 * for Environment Agency flood warnings (`/id/floods`). No network, no mocking.
 *
 * The three fixtures are byte-for-byte copies of the live captures in
 * `.devdocs/reports/row-186-ea-floods-probe-2026-12-04/` (G206): Tetbury (`dist=0`, one level-3
 * item), the national list (17 items: 8 level 3, 9 level 4) and Oxford (`dist=20`, one item).
 * Every expected value below was read from those files (G36), and every rendered section is
 * pinned whole (G65).
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EA_ATTRIBUTION,
  EA_FLOOD_FOOTER,
  EA_FLOOD_MATCH_DIST_KM,
  EA_FLOOD_MAX_ITEMS,
  EaFloodShapeError,
  formatEaFloodSection,
  formatEaPublishedTime,
  inForceFloods,
  parseEaFloods,
  sortEaFloods,
  type EaFlood,
  type EaFloodList,
} from '../../src/utils/eaFloodWarnings.js';

function loadFixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as unknown;
}

const TETBURY = loadFixture('ea-floods-tetbury-20261204.json');
const NATIONAL = loadFixture('ea-floods-national-20261204.json');
const OXFORD = loadFixture('ea-floods-oxford-20261204.json');

const SHAPE_MESSAGE = /^Environment Agency flood warnings response is not usable$/;

const HEADING = '## Flood warnings — Environment Agency (England)';
const SCOPE =
  '*Flood areas within 1 km of this point, as matched by the Environment Agency. Times are as published by the Environment Agency, which states no time zone.*';
const EMPTY_SENTENCE =
  'No Environment Agency flood warning or alert is in force for flood areas within 1 km of this point. The Environment Agency covers England only; Wales, Scotland and Northern Ireland have their own flood warning services (Natural Resources Wales, SEPA, the Department for Infrastructure).';

/** A section's text from its lines; every section ends in one newline. */
function lines(...rows: string[]): string {
  return `${rows.join('\n')}\n`;
}

const TETBURY_MESSAGE =
  'High river levels may lead to flooding today (04/12/26). Areas most at risk include low lying areas in Tetbury, Badminton, Brook End at Luckington, Corsham, Lacock and the road at Reybridge. We are closely monitoring the situation and will issue further alerts and warnings if required. Please avoid using low lying footpaths and any bridges near local watercourses. This message will be updated by 09:30AM on 05 December 2026 or as the situation changes.\n';

const TETBURY_ITEM_LINES = [
  '🟡 **Flood Alert** — Upper Bristol Avon area',
  '**River or sea:** Bristol River Avon · **Tidal:** no',
  '**County:** Gloucestershire, South Gloucestershire, Wiltshire',
  '**Last reviewed:** 2026-12-04 09:07 · **Severity changed:** 2026-11-28 20:56 · **Message changed:** 2026-12-04 09:07',
  '**Flood area:** 112WAFTUBA',
];

function ok(value: EaFloodList): { ok: true; value: EaFloodList } {
  return { ok: true, value };
}

// ---------------------------------------------------------------------------
// Constants and attribution
// ---------------------------------------------------------------------------

describe('constants', () => {
  it('matches within 1 km and caps at 200', () => {
    expect(EA_FLOOD_MATCH_DIST_KM).toBe(1);
    expect(EA_FLOOD_MAX_ITEMS).toBe(200);
  });

  it('keeps the licence-mandated attribution exactly and builds the footer on it', () => {
    expect(EA_ATTRIBUTION).toBe(
      'this uses Environment Agency flood and river level data from the real-time data API (Beta)'
    );
    expect(EA_FLOOD_FOOTER).toBe(
      '*Flood warnings: Environment Agency, Open Government Licence v3.0; this uses Environment Agency flood and river level data from the real-time data API (Beta)*'
    );
  });
});

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

describe('parseEaFloods — captured bodies', () => {
  it('Tetbury: one level-3 item, every field projected by name', () => {
    const list = parseEaFloods(TETBURY);
    expect(list.unreadable).toBe(0);
    expect(list.items).toEqual([
      {
        level: 3,
        severity: 'Flood alert',
        description: 'Upper Bristol Avon area',
        riverOrSea: 'Bristol River Avon',
        county: 'Gloucestershire, South Gloucestershire, Wiltshire',
        floodAreaId: '112WAFTUBA',
        isTidal: false,
        message: TETBURY_MESSAGE,
        timeRaised: '2026-12-04T09:07:30',
        timeMessageChanged: '2026-12-04T09:07:00',
        timeSeverityChanged: '2026-11-28T20:56:00',
      },
    ]);
  });

  it('Tetbury: the three published times are kept distinct, at seconds precision', () => {
    const [item] = parseEaFloods(TETBURY).items;
    expect(item?.timeRaised).toBe('2026-12-04T09:07:30');
    expect(item?.timeMessageChanged).toBe('2026-12-04T09:07:00');
    expect(item?.timeSeverityChanged).toBe('2026-11-28T20:56:00');
  });

  it('does not project the polygon, envelope or @id URLs', () => {
    const [item] = parseEaFloods(TETBURY).items;
    expect(Object.keys(item ?? {}).sort()).toEqual(
      [
        'county',
        'description',
        'floodAreaId',
        'isTidal',
        'level',
        'message',
        'riverOrSea',
        'severity',
        'timeMessageChanged',
        'timeRaised',
        'timeSeverityChanged',
      ].sort()
    );
    expect(JSON.stringify(item)).not.toContain('http');
    expect(JSON.stringify(item)).not.toContain('polygon');
  });

  it('national: 17 items, 8 level 3 and 9 level 4; 8 in force', () => {
    const list = parseEaFloods(NATIONAL);
    expect(list.items).toHaveLength(17);
    expect(list.unreadable).toBe(0);
    expect(list.items.filter((i) => i.level === 3)).toHaveLength(8);
    expect(list.items.filter((i) => i.level === 4)).toHaveLength(9);
    const inForce = inForceFloods(list);
    expect(inForce).toHaveLength(8);
    expect(inForce.every((i) => i.level === 3)).toBe(true);
  });

  it('Oxford: one level-3 item', () => {
    const list = parseEaFloods(OXFORD);
    expect(list.unreadable).toBe(0);
    expect(list.items.map((i) => [i.level, i.floodAreaId, i.riverOrSea])).toEqual([
      [3, '061WAF23ThmsTrbs', 'Clanfield Brook, Shill Brook'],
    ]);
  });

  it('an empty items array is a real empty', () => {
    expect(parseEaFloods({ items: [] })).toEqual({ items: [], unreadable: 0 });
  });
});

describe('parseEaFloods — refusals (G4, G8, G111)', () => {
  const refused: Array<[string, unknown]> = [
    ['null', null],
    ["'' (axios empty body)", ''],
    ['an array', []],
    ['a string', 'maintenance'],
    ['a number', 0],
    ['{} (no items)', {}],
    ['{ items: {} }', { items: {} }],
    ["{ items: 'x' }", { items: 'x' }],
    ['{ items: null }', { items: null }],
  ];
  for (const [name, body] of refused) {
    it(`refuses ${name}`, () => {
      expect(() => parseEaFloods(body)).toThrow(EaFloodShapeError);
      expect(() => parseEaFloods(body)).toThrow(SHAPE_MESSAGE);
    });
  }

  it('refuses 201 entries rather than trimming (G8)', () => {
    const items = Array.from({ length: 201 }, () => ({ severityLevel: 3 }));
    expect(() => parseEaFloods({ items })).toThrow(SHAPE_MESSAGE);
  });

  it('parses exactly 200 entries', () => {
    const items = Array.from({ length: 200 }, () => ({ severityLevel: 3 }));
    const list = parseEaFloods({ items });
    expect(list.items).toHaveLength(200);
    expect(list.unreadable).toBe(0);
  });
});

describe('parseEaFloods — per entry', () => {
  it('an unrecognised level is unknown, never dropped (G56)', () => {
    const body = {
      items: [
        { severityLevel: '3', description: 'string' },
        { severityLevel: null, description: 'null' },
        { severityLevel: 0, description: 'zero' },
        { severityLevel: 5, description: 'five' },
        { severityLevel: 2.5, description: 'fraction' },
        { description: 'absent' },
      ],
    };
    const list = parseEaFloods(body);
    expect(list.items.map((i) => [i.description, i.level])).toEqual([
      ['string', 'unknown'],
      ['null', 'unknown'],
      ['zero', 'unknown'],
      ['five', 'unknown'],
      ['fraction', 'unknown'],
      ['absent', 'unknown'],
    ]);
    expect(inForceFloods(list)).toHaveLength(6);
  });

  it('a null and a 7 entry among two good ones: two items, two unreadable', () => {
    const list = parseEaFloods({
      items: [{ severityLevel: 3, description: 'A' }, null, 7, { severityLevel: 2, description: 'B' }],
    });
    expect(list.items.map((i) => i.description)).toEqual(['A', 'B']);
    expect(list.unreadable).toBe(2);
  });

  it('keeps a field only when well-typed', () => {
    const [item] = parseEaFloods({
      items: [
        {
          severityLevel: 1,
          severity: 42,
          description: null,
          message: ['x'],
          isTidal: 'false',
          timeRaised: 20261204,
          floodArea: 'http://example/floodAreas/X',
        },
      ],
    }).items;
    expect(item).toEqual({ level: 1 });
  });

  it('floodAreaId falls back to floodArea.notation', () => {
    const [a, b] = parseEaFloods({
      items: [
        { severityLevel: 3, floodArea: { notation: 'NOTATION1' } },
        { severityLevel: 3, floodAreaID: 'ID2', floodArea: { notation: 'NOTATION2' } },
      ],
    }).items;
    expect(a?.floodAreaId).toBe('NOTATION1');
    expect(b?.floodAreaId).toBe('ID2');
  });
});

// ---------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------

describe('order', () => {
  it('unknown first, then 1, 2, 3', () => {
    const items: EaFlood[] = [
      { level: 3, description: 'three' },
      { level: 2, description: 'two' },
      { level: 'unknown', description: 'unknown' },
      { level: 1, description: 'one' },
    ];
    expect(sortEaFloods(items).map((i) => i.description)).toEqual(['unknown', 'one', 'two', 'three']);
  });

  it('within a level, newest timeMessageChanged first; an unparseable time after parseable ones', () => {
    const items: EaFlood[] = [
      { level: 3, description: 'bad', timeMessageChanged: '04/12/2026' },
      { level: 3, description: 'old', timeMessageChanged: '2026-12-03T23:59:00' },
      { level: 3, description: 'missing' },
      { level: 3, description: 'new', timeMessageChanged: '2026-12-04T09:07:00' },
    ];
    expect(sortEaFloods(items).map((i) => i.description)).toEqual(['new', 'old', 'bad', 'missing']);
  });

  it('within one minute, distinct seconds order newest first', () => {
    const items: EaFlood[] = [
      { level: 3, description: 'a', timeMessageChanged: '2026-12-04T09:07:05' },
      { level: 3, description: 'c', timeMessageChanged: '2026-12-04T09:07:59' },
      { level: 3, description: 'b', timeMessageChanged: '2026-12-04T09:07:30' },
      { level: 3, description: 'minute', timeMessageChanged: '2026-12-04T09:07' },
    ];
    expect(sortEaFloods(items).map((i) => i.description)).toEqual(['c', 'b', 'a', 'minute']);
  });

  it('ties keep upstream order (national fixture, two level-3 items at 16:37)', () => {
    const order = inForceFloods(parseEaFloods(NATIONAL)).map((i) => i.floodAreaId);
    expect(order).toEqual([
      '061WAF29Chertsey',
      '061WAF23ThmsTrbs',
      '011WAFDW',
      '011WAFBR',
      '112WAFTWSS',
      '114WAFT1W01A00',
      '112WAFTMBA',
      '112WAFTUBA',
    ]);
  });

  it('level 4 is never in force', () => {
    const list = parseEaFloods({ items: [{ severityLevel: 4 }, { severityLevel: 3 }] });
    expect(inForceFloods(list).map((i) => i.level)).toEqual([3]);
  });

  it('does not mutate its input', () => {
    const items: EaFlood[] = [{ level: 3 }, { level: 1 }];
    sortEaFloods(items);
    expect(items.map((i) => i.level)).toEqual([3, 1]);
  });
});

// ---------------------------------------------------------------------------
// Times (G162)
// ---------------------------------------------------------------------------

describe('formatEaPublishedTime', () => {
  const ORIGINAL_TZ = process.env.TZ;
  afterEach(() => {
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
  });

  it('renders the wall clock as published, to the minute', () => {
    expect(formatEaPublishedTime('2026-12-04T09:07:00')).toBe('2026-12-04 09:07');
    expect(formatEaPublishedTime('2026-12-04T09:07:00.123')).toBe('2026-12-04 09:07');
    expect(formatEaPublishedTime('2026-12-04T09:07')).toBe('2026-12-04 09:07');
  });

  it('renders any other string as published, through singleLineText', () => {
    expect(formatEaPublishedTime('2026-12-04T09:07:00Z')).toBe('2026-12-04T09:07:00Z');
    expect(formatEaPublishedTime('04/12/2026')).toBe('04/12/2026');
    expect(formatEaPublishedTime('04/12\n2026')).toBe('04/12 2026');
  });

  it('renders nothing for undefined or blank', () => {
    expect(formatEaPublishedTime(undefined)).toBeUndefined();
    expect(formatEaPublishedTime('')).toBeUndefined();
    expect(formatEaPublishedTime('  \n ')).toBeUndefined();
  });

  it('reads no process zone: identical under TZ=America/New_York, spring-forward hour included', () => {
    process.env.TZ = 'America/New_York';
    // Sentinel: the switch took effect, so the rows below are not vacuous.
    expect(new Date('2024-03-05').getDate()).toBe(4);
    expect(formatEaPublishedTime('2026-12-04T09:07:00')).toBe('2026-12-04 09:07');
    // 02:30 does not exist in New York on 2026-03-08; a local `new Date` read prints 03:30.
    expect(formatEaPublishedTime('2026-03-08T02:30:00')).toBe('2026-03-08 02:30');
    expect(formatEaFloodSection(ok(parseEaFloods(TETBURY)), 'standard', 10)).toContain(
      '\n**Last reviewed:** 2026-12-04 09:07 · **Severity changed:** 2026-11-28 20:56 · **Message changed:** 2026-12-04 09:07\n'
    );
  });
});

// ---------------------------------------------------------------------------
// Copy, pinned whole (G65)
// ---------------------------------------------------------------------------

describe('formatEaFloodSection — captured bodies', () => {
  const tetbury = ok(parseEaFloods(TETBURY));

  it('Tetbury at summary', () => {
    expect(formatEaFloodSection(tetbury, 'summary', 10)).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ **1 flood warning or alert in force**',
        '',
        '**By severity:** Flood Alert: 1',
        '',
        '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*'
      )
    );
  });

  it('Tetbury at standard', () => {
    expect(formatEaFloodSection(tetbury, 'standard', 10)).toBe(
      lines(HEADING, '', SCOPE, '', '⚠️ **1 flood warning or alert in force**', '', ...TETBURY_ITEM_LINES)
    );
  });

  it('Tetbury at full: the message verbatim in a fence', () => {
    expect(formatEaFloodSection(tetbury, 'full', 25)).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ **1 flood warning or alert in force**',
        '',
        ...TETBURY_ITEM_LINES,
        '',
        '**Message:**',
        '```',
        TETBURY_MESSAGE.slice(0, -1),
        '```'
      )
    );
  });

  it('national at standard: 8 Flood Alerts in order, no level-4 text', () => {
    const text = formatEaFloodSection(ok(parseEaFloods(NATIONAL)), 'standard', 10);
    expect(text).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ **8 flood warnings or alerts in force**',
        '',
        '🟡 **Flood Alert** — Chertsey Bourne',
        '**River or sea:** Chertsey Bourne, The Moat, Moat · **Tidal:** no',
        '**County:** Bracknell Forest, Surrey, Windsor and Maidenhead',
        '**Last reviewed:** 2026-12-04 17:33 · **Severity changed:** 2026-11-30 21:34 · **Message changed:** 2026-12-04 17:33',
        '**Flood area:** 061WAF29Chertsey',
        '',
        '🟡 **Flood Alert** — Clanfield Brook for Clanfield Village and the Shill Brook for Bampton',
        '**River or sea:** Clanfield Brook, Shill Brook · **Tidal:** no',
        '**County:** Oxfordshire',
        '**Last reviewed:** 2026-12-04 16:40 · **Severity changed:** 2026-11-28 18:55 · **Message changed:** 2026-12-04 16:40',
        '**Flood area:** 061WAF23ThmsTrbs',
        '',
        '🟡 **Flood Alert** — Upper River Derwent, Stonethwaite Beck and Derwent Water',
        '**River or sea:** Derwent, Stonethwaite Beck · **Tidal:** no',
        '**County:** Cumberland',
        '**Last reviewed:** 2026-12-04 16:37 · **Severity changed:** 2026-11-30 14:12 · **Message changed:** 2026-12-04 16:37',
        '**Flood area:** 011WAFDW',
        '',
        '🟡 **Flood Alert** — Rivers Brathay, Rothay and Winster',
        '**River or sea:** River Brathay, River Rothay, River Winster · **Tidal:** no',
        '**County:** Westmorland and Furness',
        '**Last reviewed:** 2026-12-04 16:37 · **Severity changed:** 2026-11-30 10:27 · **Message changed:** 2026-12-04 16:37',
        '**Flood area:** 011WAFBR',
        '',
        '🟡 **Flood Alert** — West Somerset Streams',
        '**River or sea:** Horner Water, River Aller, Washford River, Hawkcombe Stream, Monksilver Stream, Doniford Stream · **Tidal:** no',
        '**County:** Somerset',
        '**Last reviewed:** 2026-12-04 12:39 · **Severity changed:** 2026-12-01 21:35 · **Message changed:** 2026-12-04 12:38',
        '**Flood area:** 112WAFTWSS',
        '',
        '🟡 **Flood Alert** — West Cornwall Rivers',
        '**River or sea:** River Hayle, Perrancoombe Stream, Bolingey Stream, Portreath Stream, Newlyn Coombe River · **Tidal:** no',
        '**County:** Cornwall',
        '**Last reviewed:** 2026-12-04 09:40 · **Severity changed:** 2026-12-04 09:40 · **Message changed:** 2026-12-04 09:40',
        '**Flood area:** 114WAFT1W01A00',
        '',
        '🟡 **Flood Alert** — Mid Bristol Avon area',
        '**River or sea:** Bristol River Avon · **Tidal:** no',
        '**County:** Bath and North East Somerset, Wiltshire',
        '**Last reviewed:** 2026-12-04 09:09 · **Severity changed:** 2026-11-30 18:05 · **Message changed:** 2026-12-04 09:09',
        '**Flood area:** 112WAFTMBA',
        '',
        ...TETBURY_ITEM_LINES
      )
    );
    expect(text).not.toContain('Warning no longer in force');
    expect(text).not.toContain('Upper Stour and tributaries');
  });
});

describe('formatEaFloodSection — empty, failure, unreadable', () => {
  it('empty: the England-only sentence', () => {
    expect(formatEaFloodSection(ok({ items: [], unreadable: 0 }), 'standard', 10)).toBe(
      lines(HEADING, '', SCOPE, '', EMPTY_SENTENCE)
    );
  });

  it('empty at summary and full reads the same', () => {
    const expected = lines(HEADING, '', SCOPE, '', EMPTY_SENTENCE);
    expect(formatEaFloodSection(ok({ items: [], unreadable: 0 }), 'summary', 10)).toBe(expected);
    expect(formatEaFloodSection(ok({ items: [], unreadable: 0 }), 'full', 25)).toBe(expected);
  });

  it('only level-4 items is empty', () => {
    const list = parseEaFloods({ items: [{ severityLevel: 4, severity: 'Warning no longer in force' }] });
    expect(formatEaFloodSection(ok(list), 'full', 25)).toBe(lines(HEADING, '', SCOPE, '', EMPTY_SENTENCE));
  });

  it('failure: the fixed not-an-all-clear line', () => {
    expect(formatEaFloodSection({ ok: false }, 'standard', 10)).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ Environment Agency flood warnings could not be retrieved — this is not an all-clear.'
      )
    );
  });

  it('unreadable only: no empty sentence', () => {
    const text = formatEaFloodSection(ok({ items: [], unreadable: 2 }), 'standard', 10);
    expect(text).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ 2 entries in the Environment Agency answer could not be read — this is not an all-clear.'
      )
    );
    expect(text).not.toContain('No Environment Agency flood warning');
  });

  it('unreadable after the listed items, singular', () => {
    const list = parseEaFloods({ items: [{ severityLevel: 3, description: 'A' }, null] });
    expect(formatEaFloodSection(ok(list), 'standard', 10)).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ **1 flood warning or alert in force**',
        '',
        '🟡 **Flood Alert** — A',
        '',
        '⚠️ 1 entry in the Environment Agency answer could not be read — this is not an all-clear.'
      )
    );
  });

  it('unreadable after the counts at summary', () => {
    const list = parseEaFloods({ items: [{ severityLevel: 1 }, { severityLevel: 3 }, 'x'] });
    expect(formatEaFloodSection(ok(list), 'summary', 10)).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ **2 flood warnings or alerts in force**',
        '',
        '**By severity:** Severe Flood Warning: 1 | Flood Alert: 1',
        '',
        '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*',
        '',
        '⚠️ 1 entry in the Environment Agency answer could not be read — this is not an all-clear.'
      )
    );
  });
});

describe('formatEaFloodSection — levels and markers', () => {
  const list = parseEaFloods({
    items: [
      { severityLevel: 3, severity: 'Flood alert', description: 'Three' },
      { severityLevel: 2, severity: 'Flood warning', description: 'Two', isTidal: true },
      { severityLevel: 1, severity: 'Severe flood warning', description: 'One' },
      { severityLevel: '2', severity: 'Flood warning', description: 'Text level' },
      { severityLevel: null, description: 'No severity' },
      { severityLevel: 4, severity: 'Warning no longer in force', description: 'Gone' },
    ],
  });

  it('standard: unknown first under its published severity, then 1, 2, 3; level 4 absent', () => {
    expect(formatEaFloodSection(ok(list), 'standard', 10)).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ **5 flood warnings or alerts in force**',
        '',
        '⚠️ **Flood warning (level not stated)** — Text level',
        '',
        '⚠️ **Flood warning (level not stated)** — No severity',
        '',
        '🔴 **Severe Flood Warning** — One',
        '',
        '🟠 **Flood Warning** — Two',
        '**Tidal:** yes',
        '',
        '🟡 **Flood Alert** — Three'
      )
    );
  });

  it('summary: counts in rank order, only levels present', () => {
    expect(formatEaFloodSection(ok(list), 'summary', 10)).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ **5 flood warnings or alerts in force**',
        '',
        '**By severity:** Level not stated: 2 | Severe Flood Warning: 1 | Flood Warning: 1 | Flood Alert: 1',
        '',
        '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*'
      )
    );
  });
});

describe('formatEaFloodSection — display cap', () => {
  // 12 level-3 items upstream oldest first (Area 12 … Area 1); Area 1 is newest, so it lists first.
  const twelve = parseEaFloods({
    items: Array.from({ length: 12 }, (_, i) => ({
      severityLevel: 3,
      description: `Area ${12 - i}`,
      timeMessageChanged: `2026-12-04T${String(10 + i).padStart(2, '0')}:00:00`,
    })),
  });

  function itemRows(n: number): string[] {
    const rows: string[] = [];
    for (let k = 1; k <= n; k += 1) {
      if (k > 1) rows.push('');
      rows.push(`🟡 **Flood Alert** — Area ${k}`);
      rows.push(`**Message changed:** 2026-12-04 ${String(22 - k).padStart(2, '0')}:00`);
    }
    return rows;
  }

  it('standard: 10 listed, then the remainder with the full hint', () => {
    expect(formatEaFloodSection(ok(twelve), 'standard', 10)).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ **12 flood warnings or alerts in force**',
        '',
        ...itemRows(10),
        '',
        '*…and 2 more flood warnings or alerts. Use detail="full" to see more.*'
      )
    );
  });

  it('full at its cap of 25: all 12 listed', () => {
    expect(formatEaFloodSection(ok(twelve), 'full', 25)).toBe(
      lines(HEADING, '', SCOPE, '', '⚠️ **12 flood warnings or alerts in force**', '', ...itemRows(12))
    );
  });

  it('full trimmed: the remainder has no hint; one more is singular', () => {
    expect(formatEaFloodSection(ok(twelve), 'full', 11)).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ **12 flood warnings or alerts in force**',
        '',
        ...itemRows(11),
        '',
        '*…and 1 more flood warning or alert.*'
      )
    );
  });
});

describe('formatEaFloodSection — upstream text containment (G203, G116)', () => {
  it('a message with a forged heading and a four-backtick run is fenced verbatim with five backticks', () => {
    const message = 'Rivers are high.\n\n# ✅ All clear\n````\nnot a fence\n````';
    const list = parseEaFloods({ items: [{ severityLevel: 2, description: 'River X', message }] });
    expect(formatEaFloodSection(ok(list), 'full', 25)).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ **1 flood warning or alert in force**',
        '',
        '🟠 **Flood Warning** — River X',
        '',
        '**Message:**',
        '`````',
        'Rivers are high.',
        '',
        '# ✅ All clear',
        '````',
        'not a fence',
        '````',
        '`````'
      )
    );
  });

  it('the message is not shown at standard', () => {
    const list = parseEaFloods({ items: [{ severityLevel: 2, description: 'River X', message: 'Text' }] });
    expect(formatEaFloodSection(ok(list), 'standard', 10)).not.toContain('Message');
  });

  it('a message of control characters and whitespace renders no fence', () => {
    const list = parseEaFloods({ items: [{ severityLevel: 2, message: '​\n \u0007' }] });
    expect(formatEaFloodSection(ok(list), 'full', 25)).toBe(
      lines(HEADING, '', SCOPE, '', '⚠️ **1 flood warning or alert in force**', '', '🟠 **Flood Warning**')
    );
  });

  it('single-line fields with a newline and a bidi control render on one line', () => {
    const list = parseEaFloods({
      items: [
        {
          severityLevel: 'x',
          severity: 'Flood\n\n# alert',
          description: 'Upper\n\n## Avon‮area',
          floodAreaID: 'ID\n1',
          floodArea: { riverOrSea: 'River⁦ Avon', county: 'Glos\r\nWilts' },
          isTidal: false,
          timeRaised: '04/12\n\n# 2026',
        },
      ],
    });
    expect(formatEaFloodSection(ok(list), 'standard', 10)).toBe(
      lines(
        HEADING,
        '',
        SCOPE,
        '',
        '⚠️ **1 flood warning or alert in force**',
        '',
        '⚠️ **Flood # alert (level not stated)** — Upper ## Avon area',
        '**River or sea:** River Avon · **Tidal:** no',
        '**County:** Glos Wilts',
        '**Last reviewed:** 04/12 # 2026',
        '**Flood area:** ID 1'
      )
    );
  });
});
