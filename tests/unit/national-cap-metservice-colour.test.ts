/**
 * New Zealand: the circle of a warning follows MetService's own colour when that is stronger than the circle of the
 * severity (plan-tour-3-warnings D4). MetService sends its orange warnings as `Moderate` and its red ones as `Severe`, so
 * Wellington read a yellow circle above `Heavy Rain Warning - Orange`.
 *
 * Raw documents through the real service on a mocked axios.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: { create: vi.fn(() => ({ get: mockGet, interceptors: { response: { use: vi.fn() } } })) }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { flattenCapAlert, parseCapDocument } from '../../src/utils/capParse.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const POINT = { latitude: -41.2866, longitude: 174.7756 };
const AREA = '-42,174 -42,176 -40,176 -40,174 -42,174';

interface Doc {
  severity?: string;
  /** Each is the value of a `ColourCode`. */
  colours?: string[];
  parameter?: string;
  area?: string;
  /** The number in the message, so that two entries of the list can be copies of one message. */
  message?: number;
}

const capDocument = ({ severity, colours = [], parameter = 'ColourCode', area = 'Wellington' }: Doc, index = 0): string =>
  '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
  `<identifier>nz-${index}</identifier><sender>https://www.metservice.com</sender><sent>2027-01-01T09:13:08+13:00</sent>` +
  `<status>Actual</status><msgType>Alert</msgType><scope>Public</scope><info><category>Met</category><event>rain ${index}</event>` +
  `<urgency>Future</urgency>${severity === undefined ? '' : `<severity>${severity}</severity>`}<certainty>Likely</certainty>` +
  `<expires>2027-01-03T0${index}:00:00+13:00</expires><headline>Heavy Rain ${index}</headline>` +
  colours.map(value => `<parameter><valueName>${parameter}</valueName><value>${value}</value></parameter>`).join('') +
  `<area><areaDesc>${area}</areaDesc><polygon>${AREA}</polygon></area></info></alert>`;

const warningOf = (doc: Doc, code = 'nz') => flattenCapAlert(parseCapDocument(capDocument(doc)), NATIONAL_CAP_FEEDS[code], code);

async function ask(docs: Doc[], detail = 'standard'): Promise<string> {
  const url = (i: number): string => `https://alerts.metservice.com/cap/alert?id=nz-${i}`;
  const bodies = new Map(docs.map((doc, i) => [url(i), capDocument(doc, doc.message ?? i)]));
  bodies.set(NATIONAL_CAP_FEEDS.nz.indexUrl,
    '<?xml version="1.0"?><rss version="2.0"><channel><title>MetService</title><link>https://www.metservice.com</link>' +
    docs.map((_, i) => `<item><title>Rain</title><link>${url(i)}</link><guid>nz-${i}</guid></item>`).join('') + '</channel></rss>');
  mockGet.mockImplementation(async (address: string) => {
    const data = bodies.get(address);
    if (data === undefined) {
      throw new Error(`not served: ${address}`);
    }
    return { status: 200, data, headers: {} };
  });
  const result = await handleGetAlerts(
    { ...POINT, detail }, {} as unknown as NOAAService, { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService, undefined, undefined, nominatimAnswering('nz'), undefined, new NationalCapService()
  );
  return result.content[0].text;
}

const circles = (text: string): string[] => text.split('\n').filter(line => / \*\*rain \d\*\*$/.test(line)).map(line => line.split(' ')[0]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-01T06:16:41Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the circle of a New Zealand warning', () => {
  it.each([
    ['Moderate', 'Orange', '🟠'],
    ['Severe', 'Red', '🔴'],
    ['Minor', 'Yellow', '🟡'],
    ['Moderate', 'Yellow', '🟡'],
    // Never milder than the severity
    ['Extreme', 'Yellow', '🔴'],
    ['Severe', 'Yellow', '🟠'],
    ['Extreme', 'Orange', '🔴'],
    // Any other word is no colour
    ['Moderate', 'orange', '🟡'],
    ['Moderate', 'Purple', '🟡'],
    ['Moderate', 'constructor', '🟡']
  ])('%s with ColourCode %s is %s', async (severity, colour, circle) => {
    const text = await ask([{ severity, colours: [colour] }]);
    expect(circles(text)).toEqual([circle]);
    expect(text).toContain(`**Severity:** ${severity} |`);
  });

  it('follows the severity without a colour, and the colour without a severity', async () => {
    expect(circles(await ask([{ severity: 'Moderate' }]))).toEqual(['🟡']);
    expect(circles(await ask([{ colours: ['Orange'] }]))).toEqual(['🟠']);
  });

  it('takes the highest of several', async () => {
    expect(circles(await ask([{ severity: 'Minor', colours: ['Yellow', 'Red', 'Orange'] }]))).toEqual(['🔴']);
  });

  it('moves no warning and changes no count', async () => {
    const docs = [{ severity: 'Moderate', colours: ['Yellow'] }, { severity: 'Moderate', colours: ['Orange'] }, { severity: 'Severe', colours: ['Red'] }];
    const text = await ask(docs);
    // By severity, then by the earlier end, as before
    expect([...text.matchAll(/\*\*rain (\d)\*\*/g)].map(([, n]) => n)).toEqual(['2', '0', '1']);
    const counted = await ask(docs, 'summary');
    expect(counted).toContain('**Matched to your location:** Severe: 1 | Moderate: 2\n');
    expect(counted).toContain('- Red: Heavy Rain 2 — ');
  });
});

describe('equal copies of one warning with different colours', () => {
  const copies = (first: string[], second: string[]): Doc[] => [
    { severity: 'Moderate', colours: first, area: 'Area 0', message: 0 },
    { severity: 'Moderate', colours: second, area: 'Area 1', message: 0 }
  ];

  it.each([
    ['Yellow', 'Orange', '🟠'],
    ['Yellow', 'Red', '🔴'],
    ['Orange', 'Red', '🔴'],
    [undefined, 'Orange', '🟠'],
    [undefined, 'Yellow', '🟡'],
    [undefined, undefined, '🟡']
  ])('%s and %s are one warning with %s, in both orders', async (one, other, circle) => {
    const [a, b] = [one, other].map(colour => (colour === undefined ? [] : [colour]));
    for (const docs of [copies(a, b), copies(b, a)]) {
      const text = await ask(docs);
      expect(circles(text)).toEqual([circle]);
      expect(text).toContain('**Area:** Area 0; Area 1\n');
      expect(text).toContain('**Severity:** Moderate |');
    }
  });

  it('stay at their place, by the severity', async () => {
    const text = await ask([...copies(['Yellow'], ['Red']), { severity: 'Severe', message: 2 }]);
    expect([...text.matchAll(/\*\*rain (\d)\*\*/g)].map(([, n]) => n)).toEqual(['2', '0']);
    expect(circles(text)).toEqual(['🟠', '🔴']);
  });
});

describe('the record', () => {
  it('has the colour of the recorded document of Wellington', () => {
    const xml = readFileSync(new URL('../fixtures/national-cap-near-outline/nz-wellington.xml', import.meta.url), 'utf-8');
    const warning = flattenCapAlert(parseCapDocument(xml), NATIONAL_CAP_FEEDS.nz, 'nz');
    expect(xml).toContain(`<valueName>ColourCode</valueName><value>${warning?.colour}</value>`);
  });

  // The name as it stands in the XML. The reader trims each piece of a split text, so a space beside the split is lost.
  it.each([
    ['ColourCode', '🔴'],
    ['Colour<![CDATA[Code]]>', '🔴'],
    ['<![CDATA[ColourCode]]>', '🔴'],
    [' ColourCode ', '🔴'],
    ['Colour Code', '🟡'],
    ['Colour <![CDATA[Code]]>', '🟡'],
    ['Colour<![CDATA[ Code]]>', '🟡'],
    // A name with an instruction in it is no plain text, and so no name at all, for every parameter
    ['Colour<?p x?>Code', '🟡'],
    ['Colour <?p x?>Code', '🟡']
  ])('a parameter with the name %s gives %s', async (parameter, circle) => {
    expect(circles(await ask([{ severity: 'Moderate', colours: ['Red'], parameter }]))).toEqual([circle]);
  });

  it.each([['R<![CDATA[ed]]>', '🔴'], ['R <![CDATA[ed]]>', '🟡']])('the value %s gives %s', async (value, circle) => {
    expect(circles(await ask([{ severity: 'Moderate', colours: [value] }]))).toEqual([circle]);
  });

  it('has no colour from another parameter, and none in any other feed', () => {
    expect(warningOf({ severity: 'Moderate', colours: ['Red'], parameter: 'ColourCodeHex' })).not.toHaveProperty('colour');
    for (const code of Object.keys(NATIONAL_CAP_FEEDS).filter(name => name !== 'nz')) {
      expect(warningOf({ severity: 'Moderate', colours: ['Red'] }, code), code).not.toHaveProperty('colour');
    }
  });
});
