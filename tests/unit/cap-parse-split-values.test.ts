/**
 * A CAP value that CDATA or a processing instruction splits (plan-alert-safety-leftovers-2, D1). The
 * XML parser trims each piece before it joins them, so `Can <![CDATA[cel]]>` read `Cancel` although its
 * text is `Can cel`. Such a value is unreadable now: it ends no warning and hides none.
 */

import { afterEach, describe, it, expect, vi } from 'vitest';
import { XMLParser } from 'fast-xml-parser';
import { hasUncertainExpiry, judgeCapLifecycle } from '../../src/utils/capActiveFilter.js';
import { countImpossibleExpiries, flattenCapAlert, parseCapDocument } from '../../src/utils/capParse.js';
import type { NationalCapWarning } from '../../src/types/cap.js';

const SENDER = 'met@example.org';
const SENT = '2026-12-24T08:00:00Z';
const LATER = new Date('2026-12-24T12:00:00Z');
const FEED = { preferLanguage: 'en', polygonSource: 'none' } as const;

interface Parts {
  id?: string;
  status?: string;
  msgType?: string;
  references?: string;
  sent?: string;
  info?: string;
}

const infoXml = (inner: string): string =>
  `<info><language>en</language><event>Storm</event>${inner}<area><areaDesc>Zone</areaDesc></area></info>`;

function capXml(parts: Parts = {}): string {
  return (
    '<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">\n' +
    `<identifier>${parts.id ?? 'A'}</identifier><sender>${SENDER}</sender><sent>${parts.sent ?? SENT}</sent>` +
    `${parts.status ?? '<status>Actual</status>'}${parts.msgType ?? '<msgType>Alert</msgType>'}` +
    `${parts.references === undefined ? '' : `<references>${parts.references}</references>`}` +
    `${parts.info ?? infoXml('<expires>2026-12-24T18:00:00Z</expires>')}\n</alert>`
  );
}

function warningOf(xml: string): NationalCapWarning {
  const warning = flattenCapAlert(parseCapDocument(xml), FEED, 'ph');
  if (!warning) {
    throw new Error('the document gave no record');
  }
  return warning;
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** `whole` is the word; the forms are the same for each of the four fields. */
function forms(whole: string): Array<[name: string, inner: string, isSplit: boolean]> {
  const head = whole.slice(0, 3);
  const tail = whole.slice(3);
  return [
    ['plain', whole, false],
    ['split with a space before the CDATA', `${head} <![CDATA[${tail}]]>`, true],
    ['split with a space after the CDATA', `<![CDATA[${head}]]> ${tail}`, true],
    ['split without a space', `${head}<![CDATA[${tail}]]>`, false],
    ['whole in CDATA', `<![CDATA[${whole}]]>`, false],
    ['whole in CDATA with space around it', `\n <![CDATA[${whole}]]> \n`, false],
    ['with a comment inside, beside CDATA', `${head}<!-- note --><![CDATA[${tail}]]>`, false],
    ['with a numeric reference beside CDATA', `&#x${whole.charCodeAt(0).toString(16)};${whole.slice(1, 3)}<![CDATA[${tail}]]>`, false]
  ];
}

describe('the lifecycle fields of a document with CDATA', () => {
  it.each(forms('Actual'))('status %s', (_name, inner, isSplit) => {
    expect(parseCapDocument(capXml({ status: `<status>${inner}</status>` })).status).toBe(isSplit ? '' : 'Actual');
  });

  it.each(forms('Cancel'))('msgType %s', (_name, inner, isSplit) => {
    expect(parseCapDocument(capXml({ msgType: `<msgType>${inner}</msgType>` })).msgType).toBe(isSplit ? '' : 'Cancel');
  });

  it.each(forms('2026-12-24T10:00:00Z'))('expires %s', (_name, inner, isSplit) => {
    const doc = parseCapDocument(capXml({ info: infoXml(`<expires>${inner}</expires>`) }));
    expect(doc.info?.[0].expires).toBe(isSplit ? '' : '2026-12-24T10:00:00Z');
  });

  it.each(forms('AllClear'))('responseType %s', (_name, inner, isSplit) => {
    const doc = parseCapDocument(capXml({ info: infoXml(`<responseType>${inner}</responseType>`) }));
    expect(doc.info?.[0].responseType).toEqual(isSplit ? [] : ['AllClear']);
  });

  it.each([
    ['in one line', '<status>Act <?p x?>ual</status>', ''],
    ['in several lines', '<status>Act\n<?p x?>\nual</status>', ''],
    ['with no space', '<status>Act<?p x?>ual</status>', 'Actual'],
    ['before the word', '<status><?p x?> Actual</status>', 'Actual']
  ])('a processing instruction in status, %s', (_name, status, text) => {
    expect(parseCapDocument(capXml({ status })).status).toBe(text);
  });

  it('reads a split status with an attribute, and one split copy of two, as unreadable', () => {
    expect(parseCapDocument(capXml({ status: '<status x="1">Act <![CDATA[ual]]></status>' })).status).toBe('');
    expect(
      parseCapDocument(capXml({ status: '<status>Actual</status><status>Act <![CDATA[ual]]></status>' })).status
    ).toBe('');
  });

  it('reads the split value of the second block, with an empty block before both', () => {
    const doc = parseCapDocument(
      capXml({
        info:
          '<info/>' +
          infoXml('<expires>2026-12-24T18:00:00Z</expires><responseType>AllClear</responseType>') +
          infoXml('<expires>2026-12-2 <![CDATA[4T10:00:00Z]]></expires><responseType>All <![CDATA[Clear]]></responseType>')
      })
    );
    expect(doc.info?.map(info => [info.expires, info.responseType])).toEqual([
      ['2026-12-24T18:00:00Z', ['AllClear']],
      ['', []]
    ]);
  });

  it('keeps a space inside the CDATA, so the value is no known word and no certain time', () => {
    const doc = parseCapDocument(
      capXml({
        status: '<status>Act<![CDATA[ ual]]></status>',
        msgType: '<msgType>Can<![CDATA[ cel]]></msgType>',
        info: infoXml('<expires>2026-12-2<![CDATA[ 4T10:00:00Z]]></expires>')
      })
    );
    expect([doc.status, doc.msgType, doc.info?.[0].expires]).toEqual(['Act ual', 'Can cel', '2026-12-2 4T10:00:00Z']);
    const warning = flattenCapAlert(doc, FEED, 'ph');
    expect(warning && judgeCapLifecycle([warning], LATER).unread).toEqual([warning]);
  });

  it('keeps a whole AllClear beside a split one', () => {
    const doc = parseCapDocument(
      capXml({
        info: infoXml('<responseType/><responseType>All <![CDATA[Clear]]></responseType><responseType>AllClear</responseType>')
      })
    );
    expect(doc.info?.[0].responseType).toEqual(['', 'AllClear']);
  });

  it.each(['cap', 'cap-1.2', 'c_p'])('finds the root behind the prefix %s', prefix => {
    const xml = capXml({ status: '<status>Act <![CDATA[ual]]></status>' })
      .replace('<alert xmlns=', `<${prefix}:alert xmlns:${prefix}=`)
      .replace('</alert>', `</${prefix}:alert>`);
    expect(parseCapDocument(`\uFEFF \n${xml}`).status).toBe('');
  });

  it('leaves every other field as it was', () => {
    const doc = parseCapDocument(
      capXml({ info: '<info><event>Heavy <![CDATA[rain]]></event><headline>  two  words </headline></info>' })
    );
    expect(doc.info?.[0]).toMatchObject({ event: 'Heavyrain', headline: 'two  words', responseType: [] });
  });
});

describe('a split value in the lifecycle', () => {
  const warning = warningOf(capXml({ id: 'OLD' }));
  const references = `${SENDER},OLD,${SENT}`;

  it.each([
    ['msgType', { msgType: '<msgType>Can <![CDATA[cel]]></msgType>' }],
    ['status', { msgType: '<msgType>Cancel</msgType>', status: '<status>Act <![CDATA[ual]]></status>' }]
  ])('a Cancel with a split %s ends nothing', (_name, parts) => {
    const cancel = warningOf(capXml({ id: 'NEW', references, ...parts }));
    expect(judgeCapLifecycle([warning, cancel], LATER).active).toContain(warning);
  });

  it.each([
    ['full, split with a space', `${SENDER},OL <![CDATA[D]]>,${SENT}`, true],
    ['bare, split with a space', 'OL <![CDATA[D]]>', true],
    ['full, split by an instruction', `${SENDER},OL <?p x?>D,${SENT}`, true],
    ['full, split without a space', `${SENDER},OL<![CDATA[D]]>,${SENT}`, false],
    ['full, whole in CDATA', ` <![CDATA[${references}]]> `, false],
    ['full, plain beside CDATA in another field', references, false]
  ])('a Cancel with a reference that is %s', (_name, text, isSplit) => {
    const cancel = capXml({ id: 'NEW', references: text, msgType: '<msgType><![CDATA[Cancel]]></msgType>' });
    expect(parseCapDocument(cancel).references).toBe(isSplit ? '' : references);
    expect(judgeCapLifecycle([warning, warningOf(cancel)], LATER).active).toEqual(isSplit ? [warning] : []);
  });

  it.each(['Cancel', 'Update'])('a bare %s with a split sent ends nothing, because its time is not known', msgType => {
    const holder = (sent: string): NationalCapWarning =>
      warningOf(capXml({ id: 'NEW', references: 'OLD', sent, msgType: `<msgType>${msgType}</msgType>` }));
    const split = holder('2026-12-24T0 <![CDATA[9:00:00Z]]>');
    expect(judgeCapLifecycle([warning, split], LATER).active).toContain(warning);
    expect(judgeCapLifecycle([warning, holder('2026-12-24T0<![CDATA[9:00:00Z]]>')], LATER).active).not.toContain(warning);
  });

  it('a warning with a split sent keeps the time as read, so no reference and no count reads it more loosely', () => {
    const split = warningOf(capXml({ id: 'OLD', sent: '2026-12-24T1 <![CDATA[1:00:00Z]]>', info: infoXml('<expires>2026-12-24T10:00:00Z</expires>') }));
    expect(split.sent).toBe('2026-12-24T11:00:00Z');
    expect(countImpossibleExpiries([split], LATER)).toBe(1);
    const open = { ...split, expires: undefined };
    const cancel = warningOf(capXml({ id: 'NEW', references, msgType: '<msgType>Cancel</msgType>' }));
    expect(judgeCapLifecycle([open, cancel], LATER).active).toEqual([open]);
  });

  it('a Cancel with no info and a split reference is no usable document', () => {
    const cancel = capXml({ msgType: '<msgType>Cancel</msgType>', references: 'OL <![CDATA[D]]>', info: ' ' });
    expect(flattenCapAlert(parseCapDocument(cancel), FEED, 'ph')).toBeUndefined();
  });

  it('a Cancel split without a space ends the warning', () => {
    const cancel = warningOf(capXml({ id: 'NEW', references, msgType: '<msgType>Can<![CDATA[cel]]></msgType>' }));
    expect(judgeCapLifecycle([warning, cancel], LATER)).toEqual({ active: [], unread: [] });
  });

  it('a warning with a split expires stays past that time, with an end that is not certain', () => {
    const split = warningOf(capXml({ info: infoXml('<expires>2026-12-2 <![CDATA[4T10:00:00Z]]></expires>') }));
    expect(judgeCapLifecycle([split], LATER).active).toEqual([split]);
    expect(hasUncertainExpiry(split)).toBe(true);
  });
});

describe('the number of parses', () => {
  it.each([
    ['no CDATA', capXml(), 1],
    ['only a stylesheet above the root', `<?xml version="1.0"?>\n<?xml-stylesheet href="a.xsl"?>\n${capXml()}`, 1],
    ['CDATA inside', capXml({ status: '<status><![CDATA[Actual]]></status>' }), 2],
    ['a processing instruction inside', capXml({ status: '<status><?p?>Actual</status>' }), 2]
  ])('%s', (_name, xml, parses) => {
    const parse = vi.spyOn(XMLParser.prototype, 'parse');
    expect(parseCapDocument(xml).status).toBe('Actual');
    expect(parse).toHaveBeenCalledTimes(parses);
  });
});
