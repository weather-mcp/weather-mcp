/**
 * MeteoAlarm's short Atom list, read into document links. The rule under test: a list that is not
 * whole, not current or not of this country is an error, never an empty list, and an entry that names
 * no usable document is counted.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COUNTRY_FEEDS } from '../../src/services/meteoalarm.js';
import {
  isMeteoAlarmIndexStale,
  MeteoAlarmIndexError,
  readMeteoAlarmIndex,
  type MeteoAlarmIndex
} from '../../src/utils/meteoAlarmIndex.js';

const INDEX = readFileSync(new URL('../fixtures/meteoalarm-netherlands/index.xml', import.meta.url), 'utf-8');
const NOW = new Date('2026-12-24T10:20:00Z');
const FOLDER = 'https://feeds.meteoalarm.org/api/v1/warnings/feeds-netherlands/';

/** The ten documents of the saved list, in its own order. */
const TEN = [
  '954755d0-4545-4f58-8cc7-fd6987089e48',
  '89b7bb0f-d49b-4e15-9050-7bcaeff3079c',
];

function read(xml: string, now = NOW): MeteoAlarmIndex {
  return readMeteoAlarmIndex(xml, 'nl', 'netherlands', now);
}

function entry(name: string, severity = 'Moderate', link = `${FOLDER}${name}`): string {
  return (
    `<entry><cap:severity>${severity}</cap:severity>` +
    `<link type="application/cap+xml" href="${link}"/><id>${name}</id></entry>`
  );
}

interface FeedParts {
  id?: string;
  updated?: string;
  extra?: string;
}

function feed(entries: string, { id, updated, extra }: FeedParts = {}): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<id>${id ?? 'tag:meteoalarm.org,2021-02-19:NL'}</id><title>MeteoAlarm</title>` +
    (updated === '' ? '' : `<updated>${updated ?? '2026-12-24T10:10:40.140450Z'}</updated>`) +
    `${extra ?? ''}${entries}</feed>`
  );
}

function names(index: MeteoAlarmIndex): string[] {
  return index.documents.map(({ url }) => url.slice(FOLDER.length));
}

/** The reason of the refusal; its text must be one of the two fixed ones, so it holds nothing of the body. */
function refusal(xml: string, now = NOW): string {
  try {
    read(xml, now);
  } catch (error) {
    expect(error).toBeInstanceOf(MeteoAlarmIndexError);
    const { reason, message } = error as MeteoAlarmIndexError;
    expect(message).toBe(
      reason === 'stale' ? 'MeteoAlarm list is out of date' : 'MeteoAlarm list has an unexpected shape'
    );
    return reason;
  }
  throw new Error('expected a refusal, the list was read');
}

describe('the saved Dutch list', () => {
  it('names ten documents in 26 entries', () => {
    expect(INDEX.split('<entry>')).toHaveLength(27);
    const index = read(INDEX);
    expect(index.documents).toHaveLength(10);
    expect(new Set(names(index)).size).toBe(10);
    expect(names(index).slice(0, 2)).toEqual(TEN);
    expect(index.documents[9].url).toBe(`${FOLDER}7c9a9320-69b2-419d-ac67-c949ca21f3fb`);
    expect(index.unreadable).toBe(0);
    expect(index.updated).toBe('2026-12-24T10:10:40.140450Z');
  });

  it('is refused when its end is missing', () => {
    expect(refusal(INDEX.slice(0, 30_000))).toBe('shape');
    expect(refusal(INDEX.slice(0, INDEX.lastIndexOf('</feed>')))).toBe('shape');
  });

  it('is refused for another country', () => {
    expect(() => readMeteoAlarmIndex(INDEX, 'de', 'germany', NOW)).toThrow(MeteoAlarmIndexError);
  });
});

describe('order and repeats', () => {
  it('puts the most severe first and keeps the order of equal ones', () => {
    const index = read(
      feed(entry('a', 'Minor') + entry('b', 'Odd') + entry('c', 'Extreme') + entry('d', 'Minor') + entry('e', 'Severe'))
    );
    expect(names(index)).toEqual(['c', 'e', 'a', 'd', 'b']);
  });

  it('reads the extreme ones first, then a known and an unknown or missing severity in turn', () => {
    const index = read(
      feed(
        entry('a', 'Minor') + entry('b', 'Odd') + entry('c', 'Severe') + entry('d', 'Extreme') + entry('e', '') +
          entry('f', 'Unknown') + entry('g', 'Minor') + entry('g-area-2', 'Odd', `${FOLDER}g`)
      )
    );
    const lastPart = ({ url }: { url: string }): string => url.slice(FOLDER.length);
    expect(index.documents.map(lastPart)).toEqual(['d', 'c', 'a', 'g', 'b', 'e', 'f']);
    expect(index.readOrder.map(lastPart)).toEqual(['d', 'c', 'g', 'a', 'b', 'e', 'f']);
  });

  it('asks for a severe warning before twelve of unknown severity can take every request', () => {
    const unknown = Array.from({ length: 12 }, (_, i) => entry(`u${i}`, 'Unknown')).join('');
    expect(read(feed(unknown + entry('severe', 'Severe'))).readOrder[0].url).toBe(`${FOLDER}severe`);
  });

  it('counts the most severe entry of a document', () => {
    const second = entry('b-area-2', 'Extreme', `${FOLDER}b`);
    expect(names(read(feed(entry('a', 'Severe') + entry('b', 'Minor') + second)))).toEqual(['b', 'a']);
  });

  it('matches severity by id, so an empty entry in front moves nothing', () => {
    const index = read(feed(`<entry/>${entry('a', 'Minor')}${entry('b', 'Extreme')}`));
    expect(names(index)).toEqual(['b', 'a']);
    expect(index.unreadable).toBe(1);
  });
});

describe('the identifiers that the list gives a document', () => {
  const named = (name: string, identifier: string, link = `${FOLDER}${name}`): string =>
    entry(name, 'Moderate', link).replace('<link', `${identifier}<link`);
  const cap = (text: string): string => `<cap:identifier>${text}</cap:identifier>`;

  it('are the ones of the saved documents, exactly', () => {
    const { documents } = read(INDEX);
    for (const { url, identifiers } of documents) {
      const file = new URL(`../fixtures/meteoalarm-netherlands/${url.slice(FOLDER.length)}.xml`, import.meta.url);
      expect(identifiers).toEqual([/<identifier>([^<]+)/.exec(readFileSync(file, 'utf-8'))?.[1]]);
    }
  });

  it('are each named once, whichever entry gives them', () => {
    const areas = named('a', cap('A.1')) + named('a-2', cap(' A.1 '), `${FOLDER}a`) + named('a-3', cap('A.2'), `${FOLDER}a`);
    expect(read(feed(areas + named('b', cap('B')))).documents).toEqual([
      { url: `${FOLDER}a`, identifiers: ['A.1', 'A.2'] },
      { url: `${FOLDER}b`, identifiers: ['B'] }
    ]);
  });

  it.each([
    ['absent', ''],
    ['empty', cap('')],
    ['only spaces', cap('  ')],
    ['given twice', cap('A.1') + cap('A.2')]
  ])('hold an empty text for an entry whose identifier is %s', (_label, identifier) => {
    expect(read(feed(named('a', identifier))).documents).toEqual([{ url: `${FOLDER}a`, identifiers: [''] }]);
  });
});

describe('a link with a fragment', () => {
  it('is the same document as the link without it', () => {
    const index = read(feed(entry('a') + entry('a-2', 'Extreme', `${FOLDER}a#x`) + entry('a-3', 'Minor', `${FOLDER}a#`)));
    expect(names(index)).toEqual(['a']);
    expect(index.unreadable).toBe(0);
  });

  it('is another document when its query differs', () => {
    expect(names(read(feed(entry('a') + entry('a-2', 'Minor', `${FOLDER}a?v=2`))))).toEqual(['a', 'a?v=2']);
  });
});

describe('an empty list', () => {
  it('is read when the envelope is whole', () => {
    expect(read(feed(''))).toEqual({ documents: [], readOrder: [], unreadable: 0, updated: '2026-12-24T10:10:40.140450Z' });
  });

  it.each([
    ['no updated', feed('', { updated: '' })],
    ['another country', feed('', { id: 'tag:meteoalarm.org,2021-02-19:DE' })],
    ['a country code inside a longer word', feed('', { id: 'tag:meteoalarm.org,2021-02-19:XNL' })],
    ['an error element', feed('', { extra: '<error>maintenance</error>' })],
    ['an HTML page', '<!DOCTYPE html><html><body>maintenance SENTINEL</body></html>'],
    ['an RSS body', '<rss version="2.0"><channel><title>MeteoAlarm</title><link>https://meteoalarm.org</link></channel></rss>'],
    ['a JSON body', '{"warnings":[]}'],
    ['an empty string', ''],
    ['a CAP document', readFileSync(new URL(`../fixtures/meteoalarm-netherlands/${TEN[0]}.xml`, import.meta.url), 'utf-8')]
  ])('is refused with %s', (_label, xml) => {
    expect(refusal(xml)).toBe('shape');
  });
});

describe('the time of the list', () => {
  const aged = (updated: string): string => feed(entry('a'), { updated });

  it('passes at 2 h 59 min and is stale at 3 h 1 min', () => {
    expect(names(read(aged('2026-12-24T07:21:00Z')))).toEqual(['a']);
    expect(refusal(aged('2026-12-24T07:19:00Z'))).toBe('stale');
  });

  it('passes 59 minutes ahead and is refused 61 minutes ahead', () => {
    expect(names(read(aged('2026-12-24T11:19:00Z')))).toEqual(['a']);
    expect(refusal(aged('2026-12-24T11:21:00Z'))).toBe('shape');
  });

  it.each(['2026-12-24T10:10:40', '2026-02-30T10:10:40Z', 'today', ''.padEnd(3)])('is refused as "%s"', updated => {
    expect(refusal(aged(updated))).toBe('shape');
  });

  it('gives the same answer to the test of a cached list', () => {
    expect(isMeteoAlarmIndexStale('2026-12-24T07:20:00Z', NOW)).toBe(false);
    expect(isMeteoAlarmIndexStale('2026-12-24T07:19:59Z', NOW)).toBe(true);
    expect(isMeteoAlarmIndexStale('2026-12-24T10:10:40', NOW)).toBe(true);
  });
});

describe('limits', () => {
  const many = (count: number): string =>
    feed(Array.from({ length: count }, (_, i) => entry(`doc-${i}`)).join(''));

  it('reads 8,000 entries and refuses 8,001', () => {
    expect(read(many(8_000)).documents).toHaveLength(8_000);
    expect(refusal(many(8_001))).toBe('shape');
  });

  it('refuses a body over 20 MiB', () => {
    const body = feed(entry('a'));
    const padded = (bytes: number): string => body + ' '.repeat(bytes - Buffer.byteLength(body));
    expect(names(read(padded(20 * 1024 * 1024)))).toEqual(['a']);
    expect(refusal(padded(20 * 1024 * 1024 + 1))).toBe('shape');
  }, 30_000); // Reads 20 MiB: about 3 s, and over the default 5 s on a busy machine.
});

describe('an entry that names no usable document', () => {
  it.each([
    ['another host', 'https://example.org/api/v1/warnings/feeds-netherlands/x'],
    ['another country', 'https://feeds.meteoalarm.org/api/v1/warnings/feeds-germany/x'],
    ['a folder left by dots', `${FOLDER}../feeds-germany/x`],
    ['an escaped slash', `${FOLDER}..%2ffeeds-germany/x`],
    ['a port', 'https://feeds.meteoalarm.org:8443/api/v1/warnings/feeds-netherlands/x'],
    ['http', 'http://feeds.meteoalarm.org/api/v1/warnings/feeds-netherlands/x']
  ])('is counted: a link with %s', (_label, link) => {
    const index = read(feed(entry('good') + entry('bad', 'Extreme', link)));
    expect(names(index)).toEqual(['good']);
    expect(index.unreadable).toBe(1);
  });

  it('counts one bad link once, however many entries carry it', () => {
    const bad = 'https://example.org/x';
    expect(read(feed(entry('a', 'Minor', bad) + entry('b', 'Minor', bad) + entry('c', 'Minor', bad))).unreadable).toBe(1);
  });

  it('counts an entry with no link, one with no id, an empty one and an unknown member', () => {
    const noLink = '<entry><id>x</id><title>t</title></entry>';
    const noId = `<entry><link type="application/cap+xml" href="${FOLDER}y"/><title>t</title></entry>`;
    const unknown = '<warning><id>z</id></warning>';
    const index = read(feed(`${entry('good')}${noLink}${noId}<entry/>${unknown}`));
    expect(names(index)).toEqual(['good']);
    expect(index.unreadable).toBe(4);
  });

  it('counts a second link under an id that is already taken', () => {
    const index = read(feed(entry('a') + `<entry><link type="application/cap+xml" href="${FOLDER}other"/><id>a</id></entry>`));
    expect(names(index)).toEqual(['a']);
    expect(index.unreadable).toBe(1);
  });
});

describe('the id of the list', () => {
  /** As the 38 lists gave it on 2026-12-24. */
  const IDS: Array<[string, string]> = [
    ['at', 'tag:meteoalarm.org,2021-02-19:AT'],
    ['be', 'tag:meteoalarm.org,2021-02-19:BE'],
    ['ba', 'tag:meteoalarm.org,2021-02-19:BA'],
    ['bg', 'tag:meteoalarm.org,2021-02-19:BG'],
    ['hr', 'tag:meteoalarm.org,2021-02-19:HR'],
    ['cy', 'tag:meteoalarm.org,2021-02-19:CY'],
    ['cz', 'tag:meteoalarm.org,2021-02-19:CZ'],
    ['dk', 'tag:meteoalarm.org,2021-02-19:DK'],
    ['ee', 'tag:meteoalarm.org,2021-02-19:EE'],
    ['fi', 'tag:meteoalarm.org,2021-02-19:FI'],
    ['fr', 'tag:meteoalarm.org,2021-02-19:FR'],
    ['de', 'tag:meteoalarm.org,2021-02-19:DE'],
    ['gr', 'tag:meteoalarm.org,2021-02-19:GR'],
    ['hu', 'tag:meteoalarm.org,2021-02-19:HU'],
    ['is', 'tag:meteoalarm.org,2021-02-19:IS'],
    ['ie', 'tag:meteoalarm.org,2021-02-19:IE'],
    ['il', 'tag:meteoalarm.org,2021-02-19:IL'],
    ['it', 'tag:meteoalarm.org,2021-02-19:IT'],
    ['lv', 'tag:meteoalarm.org,2021-02-19:LV'],
    ['lt', 'tag:meteoalarm.org,2021-02-19:LT'],
    ['lu', 'tag:meteoalarm.org,2021-02-19:LU'],
    ['mt', 'tag:meteoalarm.org,2021-02-19:MT'],
    ['md', 'tag:meteoalarm.org,2021-02-19:MD'],
    ['me', 'tag:meteoalarm.org,2021-02-19:ME'],
    ['nl', 'tag:meteoalarm.org,2021-02-19:NL'],
    ['mk', 'tag:meteoalarm.org,2021-02-19:MK'],
    ['no', 'tag:meteoalarm.org,2021-02-19:NO'],
    ['pl', 'tag:meteoalarm.org,2021-02-19:PL'],
    ['pt', 'tag:meteoalarm.org,2021-02-19:PT'],
    ['ro', 'tag:meteoalarm.org,2021-02-19:RO'],
    ['rs', 'tag:meteoalarm.org,2021-02-19:RS'],
    ['sk', 'tag:meteoalarm.org,2021-02-19:SK'],
    ['si', 'tag:meteoalarm.org,2021-02-19:SI'],
    ['es', 'tag:meteoalarm.org,2021-02-19:ES'],
    ['se', 'tag:meteoalarm.org,2021-02-19:SE'],
    ['ch', 'tag:meteoalarm.org,2021-02-19:CH'],
    ['gb', 'tag:meteoalarm.org,2021-02-19:UK'],
    ['ua', 'tag:meteoalarm.org,2023-11-02:UA']
  ];
  const readFor = (country: string, id: string): MeteoAlarmIndex =>
    readMeteoAlarmIndex(feed('', { id }), country, 'any', NOW);

  it('names every member country once', () => {
    expect(IDS.map(([country]) => country).sort()).toEqual(Object.keys(COUNTRY_FEEDS).sort());
  });

  it.each(IDS)('%s: %s is read', (country, id) => {
    expect(readFor(country, id).documents).toEqual([]);
  });

  it.each([
    ['gb', 'tag:meteoalarm.org,2021-02-19:GB'],
    ['ua', 'tag:meteoalarm.org,2021-02-19:UK'],
    ['ch', 'tag:meteoalarm.org,2021-02-19:DE'],
    ['ch', 'tag:meteoalarm.org,2021-02-19:ch'],
    ['ch', 'tag:meteoalarm.org,:CH'],
    ['ch', 'tag:example.org,2021-02-19:CH'],
    ['ch', 'tag:meteoalarm.org,2021:02-19:CH'],
    ['ch', 'x tag:meteoalarm.org,2021-02-19:CH'],
    ['ch', 'tag:meteoalarm.org,2021-02-19:CH:1']
  ])('%s: %s is refused', (country, id) => {
    expect(() => readFor(country, id)).toThrow(new MeteoAlarmIndexError('shape'));
  });
});
