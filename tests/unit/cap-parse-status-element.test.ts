/**
 * The `status` element of a CAP document in every form the XML parser gives, from the document text
 * to the two lists of the lifecycle (plan-cap-expiry-reading, D6; G159). An element with an attribute
 * or a repeat was read as absent, so as `Actual`: a test printed as a real warning, and a test
 * cancellation ended one.
 */

import { describe, it, expect } from 'vitest';
import { judgeCapLifecycle } from '../../src/utils/capActiveFilter.js';
import { flattenCapAlert, parseCapDocument } from '../../src/utils/capParse.js';
import type { NationalCapWarning } from '../../src/types/cap.js';

const NOW = new Date('2026-12-24T12:00:00Z');
const SENDER = 'met@example.org';
const SENT = '2026-12-24T08:00:00Z';
const FEED = { preferLanguage: 'en', polygonSource: 'none' } as const;

const INFO =
  '<info><language>en</language><event>Storm</event><severity>Severe</severity>' +
  '<expires>2026-12-24T18:00:00Z</expires><headline>Storm</headline>' +
  '<area><areaDesc>Zone</areaDesc></area></info>';

/** `status` is the raw XML of the element or elements. */
function capXml(id: string, status: string, msgType: string, rest: string): string {
  return (
    `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${id}</identifier><sender>${SENDER}</sender>` +
    `<sent>${SENT}</sent>${status}<msgType>${msgType}</msgType><scope>Public</scope>${rest}</alert>`
  );
}

function warningOf(xml: string): NationalCapWarning {
  const warning = flattenCapAlert(parseCapDocument(xml), FEED, 'ph');
  if (!warning) {
    throw new Error('the document gave no record');
  }
  return warning;
}

type List = 'active' | 'unread' | 'neither';

function listOf(xml: string): List {
  const { active, unread } = judgeCapLifecycle([warningOf(xml)], NOW);
  expect(active.length + unread.length).toBeLessThanOrEqual(1);
  return active.length > 0 ? 'active' : unread.length > 0 ? 'unread' : 'neither';
}

const FORMS: Array<[name: string, xml: string, text: string | undefined, list: List]> = [
  ['absent', '', undefined, 'active'],
  ['plain Actual', '<status>Actual</status>', 'Actual', 'active'],
  ['Actual in CDATA', '<status><![CDATA[Actual]]></status>', 'Actual', 'active'],
  ['Actual with a comment', '<status><!-- note -->Actual</status>', 'Actual', 'active'],
  ['Actual with an attribute', '<status x="1">Actual</status>', 'Actual', 'active'],
  ['Actual twice', '<status>Actual</status><status>Actual</status>', 'Actual', 'active'],
  ['Actual twice, one with an attribute', '<status>Actual</status><status x="1">Actual</status>', 'Actual', 'active'],
  ['Actual with a processing instruction', '<status><?pi a="1"?>Actual</status>', 'Actual', 'active'],
  ['plain Test', '<status>Test</status>', 'Test', 'neither'],
  // Both forms printed as real warnings before, so they are counted and do not vanish.
  ['Test with an attribute', '<status x="1">Test</status>', '', 'unread'],
  ['Test twice', '<status>Test</status><status>Test</status>', '', 'unread'],
  ['an empty element', '<status/>', '', 'unread'],
  ['empty twice', '<status/><status/>', '', 'unread'],
  ['an attribute and no text', '<status x="Actual"/>', '', 'unread'],
  ['Actual, then Test', '<status>Actual</status><status>Test</status>', '', 'unread'],
  ['Test, then Actual', '<status>Test</status><status>Actual</status>', '', 'unread'],
  ['Actual, then empty', '<status>Actual</status><status/>', '', 'unread'],
  ['a child element', '<status><b>Actual</b></status>', '', 'unread'],
  ['a child element beside the text', '<status>Actual<b>x</b></status>', '', 'unread'],
  ['a child element beside Test, twice', '<status>Test<b/></status><status>Test<b/></status>', '', 'unread']
];

describe('the status element of a CAP document', () => {
  it.each(FORMS)('%s', (_name, status, text, list) => {
    const xml = capXml('a', status, 'Alert', INFO);
    expect(parseCapDocument(xml).status).toBe(text);
    expect(listOf(xml)).toBe(list);
  });

  it('a status of one space is unreadable', () => {
    const xml = capXml('a', '<status>&#32;</status>', 'Alert', INFO);
    expect(parseCapDocument(xml).status?.trim()).toBe('');
    expect(listOf(xml)).toBe('unread');
  });
});

describe('a Cancel whose status element is unusual', () => {
  const live = warningOf(capXml('live', '<status>Actual</status>', 'Alert', INFO));
  const names = `<references>${SENDER},live,${SENT}</references>`;

  /** The identifiers in force when the live warning and a `Cancel` that names it are both listed. */
  function inForce(status: string, info: string): string[] {
    const cancel = warningOf(capXml('c', status, 'Cancel', names + info));
    return judgeCapLifecycle([live, cancel], NOW).active.map(w => w.identifier);
  }

  it.each([['with no info', ''], ['with an info block', INFO]])('%s: only Actual ends the warning', (_name, info) => {
    expect(inForce('<status x="1">Test</status>', info)).toEqual(['live']);
    expect(inForce('<status>Actual</status><status>Test</status>', info)).toEqual(['live']);
    expect(inForce('<status x="1">Actual</status>', info)).toEqual([]);
  });
});
