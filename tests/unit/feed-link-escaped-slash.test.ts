/**
 * The escaped slash and backslash in a link that an alert index supplies. `isAllowedFeedUrl` reads the
 * normalised path, which keeps `%2f` and `%5c` as they are, so a link could start with the publisher's
 * own folder and still name another one on a host that decodes the path.
 *
 * The links are synthetic on purpose: no feed was seen to send one. Two of the allowlists are the
 * shipped map entries. The third is a copy of the private constant in `src/services/jma.ts`; the refusal
 * through that service is in `jma-service.test.ts`.
 */

import { describe, it, expect } from 'vitest';
import { isAllowedFeedUrl } from '../../src/utils/capParse.js';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';

const JMA_ALLOWLIST = {
  allowedHosts: ['www.data.jma.go.jp'],
  allowedPathPrefixes: ['/developer/xml/data/']
};

/** Each text follows the allowed folder. */
const REFUSED = [
  '..%2fx',
  '..%2Fx',
  '%2e%2e%2fx',
  '%2E%2E%2Fx',
  '..%5cx',
  '..%5Cx',
  '%2e%2e%5cx',
  '..%252fx',
  '..%252Fx',
  '..%255cx',
  '..%25252fx',
  '..%25255cx',
  '..%2525255Cx',
  'a%2fb.xml'
];

const ALLOWED = ['plain.xml', 'a%20b.xml', '%C3%A9.xml', '100%25.xml', 'x.xml?u=a%2fb', 'x.xml?u=a%5cb'];

describe.each([
  ['the Solomon Islands feed', NATIONAL_CAP_FEEDS.sb, 'https://cap-sources.s3.amazonaws.com/sb-met-en/'],
  ['the Indian feed', NATIONAL_CAP_FEEDS.in, 'https://sachet.ndma.gov.in/cap_public_website/'],
  ['a copy of the JMA allowlist', JMA_ALLOWLIST, 'https://www.data.jma.go.jp/developer/xml/data/']
])('isAllowedFeedUrl with %s', (_name, allowlist, folder) => {
  it.each(REFUSED)('refuses %j after the allowed folder', rest => {
    expect(isAllowedFeedUrl(`${folder}${rest}`, allowlist)).toBe(false);
  });

  it.each(ALLOWED)('allows %j after the allowed folder', rest => {
    expect(isAllowedFeedUrl(`${folder}${rest}`, allowlist)).toBe(true);
  });

  it('refuses the same link on two calls in a row', () => {
    const link = `${folder}..%2fx`;
    expect([isAllowedFeedUrl(link, allowlist), isAllowedFeedUrl(link, allowlist)]).toEqual([false, false]);
  });
});
