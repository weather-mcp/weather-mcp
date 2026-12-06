import { describe, it, expect } from 'vitest';
import { parseJmaIndex, parseJmaWarningDocument } from '../../src/utils/jmaParse.js';
import { XML_REFERENCE_DECODER } from '../../src/utils/capParse.js';

// Inline builders copied from jma-parse.test.ts (that file stays unedited as the path's lock).

/** One Atom `<entry>` for the long-term index. */
function indexEntry(opts: {
  href: string;
  title?: string;
  updated?: string;
  id?: string;
  author?: string;
}): string {
  const { href, title = '気象特別警報・警報・注意報', updated = '2026-09-03T04:28:53Z', id, author = '福井地方気象台' } =
    opts;
  return `<entry>
<title>${title}</title>
<id>${id ?? href}</id>
<updated>${updated}</updated>
<author><name>${author}</name></author>
<link type="application/xml" href="${href}"/>
<content type="text">【福井県気象警報・注意報】…</content>
</entry>`;
}

/** The Atom feed envelope around zero or more entries. */
function indexFeed(entries: string[]): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" lang="ja">
<title>長期（随時）</title>
<updated>2026-09-03T13:29:22+09:00</updated>
${entries.join('\n')}
</feed>`;
}

/** A well-formed document filename matching the JMA convention. */
function docFilename(infoType: string, officeCode: string, ts = '20260903042854', seq = '0'): string {
  return `https://www.data.jma.go.jp/developer/xml/data/${ts}_${seq}_${infoType}_${officeCode}.xml`;
}

/** One `Kind` node inside an `Item`. */
function kindXml(opts: { name: string; code?: string; status?: string; condition?: string }): string {
  const { name, code, status, condition } = opts;
  return `<Kind><Name>${name}</Name>${code ? `<Code>${code}</Code>` : ''}${
    status ? `<Status>${status}</Status>` : ''
  }${condition ? `<Condition>${condition}</Condition>` : ''}</Kind>`;
}

/** One `Item` (one Area, many Kinds). */
function itemXml(opts: { areaName: string; areaCode: string; kinds: string[] }): string {
  return `<Item>${opts.kinds.join('')}<Area><Name>${opts.areaName}</Name><Code>${opts.areaCode}</Code></Area></Item>`;
}

/** One `Warning` block at a given granularity `type`, carrying zero or more `Item`s. */
function warningBlock(type: string, items: string[]): string {
  return `<Warning type="${type}">${items.join('')}</Warning>`;
}

const CLASS10_TYPE = '気象警報・注意報（一次細分区域等）';

/** The `Report` envelope around a `Body` carrying the given `Warning` blocks. */
function reportDoc(opts: {
  warnings: string[];
  reportDateTime?: string;
  publishingOffice?: string;
  title?: string;
  infoType?: string;
  omitBody?: boolean;
}): string {
  const {
    warnings,
    reportDateTime = '2026-09-03T13:28:00+09:00',
    publishingOffice = '福井地方気象台',
    title = '福井県気象警報・注意報',
    infoType = '発表',
    omitBody = false
  } = opts;
  const body = omitBody ? '' : `<Body>${warnings.join('')}</Body>`;
  return `<Report xmlns="http://xml.kishou.go.jp/jmaxml1/">
<Control><Title>気象特別警報・警報・注意報</Title><PublishingOffice>${publishingOffice}</PublishingOffice></Control>
<Head xmlns="http://xml.kishou.go.jp/jmaxml1/informationBasis1/">
<Title>${title}</Title>
<ReportDateTime>${reportDateTime}</ReportDateTime>
<InfoType>${infoType}</InfoType>
<Headline><Text>…</Text><Information type="…">…</Information></Headline>
</Head>
${body}
</Report>`;
}


function oneKind(name: string, areaName = '嶺北', status?: string): ReturnType<typeof parseJmaWarningDocument> {
  return parseJmaWarningDocument(
    reportDoc({
      warnings: [
        warningBlock(CLASS10_TYPE, [
          itemXml({ areaName, areaCode: '180010', kinds: [kindXml({ name, code: '10', status })] })
        ])
      ]
    })
  );
}

describe('JMA numeric character references', () => {
  it('decodes a hex reference in a Kind name and an Area name', () => {
    const doc = oneKind('&#x8B66;', '&#x8B66;');
    expect(doc.areas[0].name).toBe('警');
    expect(doc.areas[0].kinds[0].name).toBe('警');
  });

  it('decodes a decimal reference', () => {
    const doc = oneKind('&#35686;', '&#35686;');
    expect(doc.areas[0].name).toBe('警');
    expect(doc.areas[0].kinds[0].name).toBe('警');
  });

  it('decodes a Status given as numeric references', () => {
    const doc = oneKind('大雨警報', '嶺北', '&#x89E3;&#x9664;');
    expect(doc.areas[0].kinds[0].status).toBe('解除');
  });

  it('decodes in a single pass: &amp;#225; stays the text &#225;', () => {
    const doc = oneKind('&amp;#225;', '&amp;#225;');
    expect(doc.areas[0].name).toBe('&#225;');
    expect(doc.areas[0].kinds[0].name).toBe('&#225;');
  });

  it.each(['&#0;', '&#xD800;', '&#x110000;', '&#x1;'])('keeps the invalid reference %s literal', ref => {
    const doc = oneKind(`a${ref}b`, `a${ref}b`);
    expect(doc.areas[0].name).toBe(`a${ref}b`);
    expect(doc.areas[0].kinds[0].name).toBe(`a${ref}b`);
  });

  it('still decodes predefined entities', () => {
    expect(oneKind('a&amp;b&lt;c').areas[0].kinds[0].name).toBe('a&b<c');
  });

  it('decodes references in a parseJmaIndex title and in the link filename', () => {
    const href = docFilename('VPWW53', '&#49;80000');
    const result = parseJmaIndex(indexFeed([indexEntry({ href, title: '&#x8B66;' })]));
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].title).toBe('警');
    expect(result.entries[0].documentUrl).toBe(docFilename('VPWW53', '180000'));
    expect(result.entries[0].infoType).toBe('VPWW53');
    expect(result.entries[0].officeCode).toBe('180000');
  });

  // The parser is module-private, so its options cannot be read. This proves behaviour, not identity:
  // the JMA parser decodes every input exactly as the exported CAP decoder does.
  it.each(['&#x8B66;', '&#35686;', '&#0;', '&#xD800;', '&#x110000;', '&#x1;', '&amp;#225;', 'a&amp;b&lt;c'])(
    'decodes %s exactly as the exported CAP decoder does',
    ref => {
      expect(oneKind(ref).areas[0].kinds[0].name).toBe(XML_REFERENCE_DECODER.decode(ref));
    }
  );
});
