/** The recorded month pages of the Japan Meteorological Agency, and made ones in the same form. For tests only. */

import { readFileSync } from 'node:fs';
import type { JmaDailyRequest } from '../../src/utils/jmaDaily.js';

export const jmaPage = (name: 'osaka-2026-12' | 'hakone-2019-10'): string =>
  readFileSync(new URL(`../fixtures/jma-daily/${name}.html`, import.meta.url), 'utf8');

export const OSAKA_DECEMBER: JmaDailyRequest = { stationId: '47772', area: '62', month: '2026-12' };
export const HAKONE_OCTOBER: JmaDailyRequest = { stationId: '0390', area: '46', month: '2019-10' };

/** The texts of one MADE day. Absent: `10.0`, `1.0` and `2.5`. */
export interface MadeDay {
  high?: string;
  low?: string;
  precip?: string;
}

/** A MADE page: the recorded header of the station's kind, and one row for each day of the month. */
export function madeJmaPage({ stationId, area, month }: JmaDailyRequest, dayOf: (date: string) => MadeDay = () => ({})): string {
  const isMain = stationId.length === 5;
  const recorded = jmaPage(isMain ? 'osaka-2026-12' : 'hakone-2019-10');
  const header = recorded.slice(recorded.indexOf('<table'), recorded.search(/<tr[^>]*><td/));
  const [width, precipAt, highAt, lowAt] = isMain ? [21, 3, 7, 8] : [18, 1, 5, 6];
  const [year, number] = month.split('-').map(Number) as [number, number];
  const query = `prec_no=${area}&block_no=${stationId}&year=${year}&month=${month.slice(5)}`;
  const rows = Array.from({ length: new Date(Date.UTC(year, number, 0)).getUTCDate() }, (_, index) => {
    const { high = '10.0', low = '1.0', precip = '2.5' } = dayOf(`${month}-${String(index + 1).padStart(2, '0')}`);
    const cells = Array.from({ length: width }, () => '9.9');
    cells[0] = `<div class="a_print"><a href="hourly_${isMain ? 's' : 'a'}1.php?${query}&day=${index + 1}&view=p1">${index + 1}</a></div>`;
    [cells[precipAt], cells[highAt], cells[lowAt]] = [precip, high, low];
    return `<tr class="mtx">${cells.map((cell) => `<td class="data_0_0">${cell}</td>`).join('')}</tr>\n`;
  });
  return `<li><a href="../index.php?${query}&day=&view=">過去の気象データ検索</a></li>\n${header}${rows.join('')}</table>\n`;
}
