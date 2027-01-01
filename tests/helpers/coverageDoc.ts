/**
 * Reads the table "Countries with official warnings" of docs/COVERAGE.md. The not-covered answer of `get_alerts` links
 * to it in place of listing the countries, so a test that a country is covered reads its row here.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const COVERAGE_PAGE = fileURLToPath(new URL('../../docs/COVERAGE.md', import.meta.url));
const HEADING = '### Countries with official warnings';

/** The one line that stands in the answer, as a literal. */
export const COVERED_COUNTRIES_LINE =
  'The countries whose official warnings this server reads are listed here: https://github.com/weather-mcp/weather-mcp/blob/main/docs/COVERAGE.md#countries-with-official-warnings\n';

export interface CoverageRow {
  country: string;
  service: string;
  matched: string;
}

/** One entry for each country, in the order of the page. A row that names several countries gives several entries. */
export function coverageRows(): CoverageRow[] {
  const sections = readFileSync(COVERAGE_PAGE, 'utf8').split(`\n${HEADING}\n`);
  if (sections.length !== 2) {
    throw new Error(`docs/COVERAGE.md must have the heading "${HEADING}" once`);
  }
  const section = sections[1].split(/\n#{2,3} /)[0];
  return section
    .split('\n')
    .filter(line => line.startsWith('| '))
    .slice(1)
    .flatMap(line => {
      const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
      if (cells.length !== 3 || cells.some(cell => cell === '')) {
        throw new Error(`A row of the coverage table is not whole: ${line}`);
      }
      const [countries, service, matched] = cells;
      return countries.split(', ').map(country => ({ country, service, matched }));
    });
}

/** `service — matching` of one country, which must stand in the table exactly once. */
export function coverageOf(country: string): string {
  const rows = coverageRows().filter(row => row.country === country);
  if (rows.length !== 1) {
    throw new Error(`${country} stands in the coverage table ${rows.length} times`);
  }
  return `${rows[0].service} — ${rows[0].matched}`;
}
