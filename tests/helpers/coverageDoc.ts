/**
 * Reads the table "Countries with official warnings" of docs/COVERAGE.md. The not-covered answer of `get_alerts` links
 * to it in place of listing the countries, so a test that a country is covered reads its row here.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const COVERAGE_PAGE = fileURLToPath(new URL('../../docs/COVERAGE.md', import.meta.url));
const TABLE_HEADER = '| Country or territory | Service | How warnings are matched |';
const TABLE_SEPARATOR = /^\|(?: *:?-{3,}:? *\|){3}$/;
const ANY_HEADING = /^ {0,3}#{1,6} +(.+?)(?: +#+)? *$/;

/** The one line that stands in the answer, as a literal. */
export const COVERED_COUNTRIES_LINE =
  'The countries whose official warnings this server reads are listed here: https://github.com/weather-mcp/weather-mcp/blob/main/docs/COVERAGE.md#countries-with-official-warnings\n';

export interface CoverageRow {
  country: string;
  service: string;
  matched: string;
}

/** The page with `\n` line ends, whatever the checkout has (G87). */
export function coveragePage(): string {
  return withUnixLineEnds(readFileSync(COVERAGE_PAGE, 'utf8'));
}

function withUnixLineEnds(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/** The fragment that GitHub gives to a heading. */
function fragmentOf(heading: string): string {
  return heading.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-');
}

/** The lines under the heading that the link in the answer opens, up to the next heading of any level. */
function linkedSection(page: string): string[] {
  const fragment = COVERED_COUNTRIES_LINE.trim().split('#')[1];
  const lines = withUnixLineEnds(page).split('\n');
  const headings = lines.flatMap((line, index) => {
    const text = ANY_HEADING.exec(line)?.[1];
    return text === undefined ? [] : [{ index, fragment: fragmentOf(text) }];
  });
  const linked = headings.filter(heading => heading.fragment === fragment);
  if (linked.length !== 1) {
    throw new Error(`docs/COVERAGE.md must have one heading for #${fragment}, and has ${linked.length}`);
  }
  const start = linked[0].index + 1;
  return lines.slice(start, headings.find(heading => heading.index >= start)?.index);
}

/** One entry for each country, in the order of `page`. A row that names several countries gives several entries. */
export function coverageRowsOf(page: string): CoverageRow[] {
  const section = linkedSection(page);
  const top = section.indexOf(TABLE_HEADER);
  if (top < 0 || !TABLE_SEPARATOR.test(section[top + 1] ?? '')) {
    throw new Error('The coverage table must have its header line and its separator line');
  }
  const below = section.slice(top + 2);
  const end = below.findIndex(line => !line.startsWith('|'));
  const rows = end < 0 ? below : below.slice(0, end);
  // A row that is cut off from the table is plain text on the page.
  if (section.filter(line => line.trimStart().startsWith('|')).length !== rows.length + 2) {
    throw new Error('The coverage table must be one block');
  }
  return rows.flatMap(line => {
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
    if (cells.length !== 3 || cells.some(cell => cell === '')) {
      throw new Error(`A row of the coverage table is not whole: ${line}`);
    }
    const [countries, service, matched] = cells;
    return countries.split(', ').map(country => ({ country, service, matched }));
  });
}

export function coverageRows(): CoverageRow[] {
  return coverageRowsOf(coveragePage());
}

/** `service — matching` of one country, which must stand in the table exactly once. */
export function coverageOf(country: string): string {
  const rows = coverageRows().filter(row => row.country === country);
  if (rows.length !== 1) {
    throw new Error(`${country} stands in the coverage table ${rows.length} times`);
  }
  return `${rows[0].service} — ${rows[0].matched}`;
}
