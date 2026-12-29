/** The recorded answers of FMI's daily station values, and made ones in the same form. For tests only. */

import { readFileSync } from 'node:fs';

const load = (name: string): string => readFileSync(new URL(`../fixtures/fmi-daily/${name}.xml`, import.meta.url), 'utf8');

export const helsinkiDecember = (): string => load('december-2026');
export const helsinkiJune1995 = (): string => load('june-1995');
export const kaisaniemi1944 = (): string => load('kaisaniemi-1944');
export const nationalDay = (): string => load('national-2026-12-26');
export const exceptionReport = (): string => load('exception');

export const secondsOf = (date: string): string => String(Date.parse(`${date}T00:00:00Z`) / 1000);

export interface MadePoint {
  id: string;
  name?: string;
  /** `lat lon` as text. */
  at: string;
}
export interface MadeRow {
  /** `lat lon` as text. */
  at: string;
  time: string;
  /** In the order of the fields, as text. */
  values: readonly string[];
}
export interface MadeAnswer {
  points: readonly MadePoint[];
  rows: readonly MadeRow[];
  fields?: readonly string[];
}

export const DAILY_FIELDS = ['tmax', 'tmin', 'rrday', 'elevation'] as const;

/** A MADE answer with these points and rows. */
export function fmiAnswerOf({ points, rows, fields = DAILY_FIELDS }: MadeAnswer): string {
  const pointText = points.map(
    ({ id, name = `Station ${id}`, at }) =>
      `<gml:pointMember><gml:Point gml:id="point-${id}"><gml:name>${name}</gml:name><gml:pos>${at} </gml:pos></gml:Point></gml:pointMember>`
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<wfs:FeatureCollection numberMatched="1" numberReturned="1" xmlns:wfs="w" xmlns:om="o" xmlns:omso="os" xmlns:gml="g" xmlns:swe="s" xmlns:gmlcov="c" xmlns:sams="ss">
<wfs:member><omso:GridSeriesObservation>
<om:featureOfInterest><sams:SF_SpatialSamplingFeature><sams:shape><gml:MultiPoint>${pointText.join('\n')}</gml:MultiPoint></sams:shape></sams:SF_SpatialSamplingFeature></om:featureOfInterest>
<om:result><gmlcov:MultiPointCoverage>
<gml:domainSet><gmlcov:SimpleMultiPoint><gmlcov:positions>
${rows.map(({ at, time }) => `${at}  ${time}`).join('\n')}
</gmlcov:positions></gmlcov:SimpleMultiPoint></gml:domainSet>
<gml:rangeSet><gml:DataBlock><gml:doubleOrNilReasonTupleList>
${rows.map(({ values }) => values.join(' ')).join(' \n')}
</gml:doubleOrNilReasonTupleList></gml:DataBlock></gml:rangeSet>
<gmlcov:rangeType><swe:DataRecord>${fields.map((name) => `<swe:field name="${name}"/>`).join('')}</swe:DataRecord></gmlcov:rangeType>
</gmlcov:MultiPointCoverage></om:result>
</omso:GridSeriesObservation></wfs:member></wfs:FeatureCollection>`;
}

/** What FMI sends when no station answers the question. */
export const NO_STATION =
  '<?xml version="1.0" encoding="UTF-8"?>\n<wfs:FeatureCollection numberMatched="0" numberReturned="0" xmlns:wfs="w"></wfs:FeatureCollection>';
