import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** A loopback source for the probe tests, and a good body for each family, dated by the caller. */

export interface SourceProbeServer {
  readonly port: number;
  /** The path and query of each request since the last reset. */
  readonly requests: string[];
  /** Sets the answer and forgets the earlier requests. */
  reset: (answer: http.RequestListener) => void;
  close: () => void;
}

export async function startSourceProbeServer(): Promise<SourceProbeServer> {
  const requests: string[] = [];
  let answer: http.RequestListener = (_req, res) => void res.end();
  const server = http.createServer((req, res) => {
    requests.push(req.url ?? '');
    answer(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    reset: next => {
      answer = next;
      requests.length = 0;
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

export const replyWith =
  (status: number, body = '', headers: http.OutgoingHttpHeaders = {}): http.RequestListener =>
  (_req, res) => {
    res.writeHead(status, headers).end(body);
  };

const iso = (atMs: number): string => new Date(atMs).toISOString();

/** One station at each place that the probe asks about. */
export function swobBody(atMs: number): string {
  const places = [[-71.07, 48.43], [-79.38, 43.65], [-115.57, 51.18]];
  return JSON.stringify({
    type: 'FeatureCollection',
    numberMatched: places.length,
    features: places.map((coordinates, i) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates },
      properties: {
        'date_tm-value': iso(atMs),
        'stn_nam-value': `STATION ${i}`,
        'msc_id-value': `700000${i}`,
        'data_pvdr-value': 'MSC',
        '_is-minutely_obs-value': false,
        air_temp: -3.2,
        'air_temp-uom': '°C',
        'air_temp-qa': 100,
      },
    })),
  });
}

/** A collection with no station, which is a proper answer at one place. */
export const SWOB_NO_STATION = JSON.stringify({ type: 'FeatureCollection', numberMatched: 0, features: [] });

const SINGAPORE_LOCATION = { latitude: 1.29, longitude: 103.85 };

/** The WBGT file has its own shape, and names no unit. */
export function neaWbgtBody(atMs: number): string {
  return JSON.stringify({
    code: 0,
    data: {
      records: [
        {
          datetime: iso(atMs),
          item: {
            readings: [
              {
                station: { id: 'S1', name: 'Station One' },
                location: { latitude: '1.29', longitude: '103.85' },
                wbgt: '29.1',
                heatStress: 'Low',
              },
            ],
          },
        },
      ],
    },
  });
}

const NEA_STATION_FILES = {
  'nea-rain': { readingType: 'TB1 Rainfall 5 Minute Total F', readingUnit: 'mm', value: 0 },
  'nea-air-temperature': { readingType: 'DBT 1M F', readingUnit: 'deg C', value: 28.4 },
  'nea-humidity': { readingType: 'RH 1M F', readingUnit: 'percentage', value: 81 },
} as const;

export function neaStationBody(product: keyof typeof NEA_STATION_FILES, atMs: number): string {
  const { readingType, readingUnit, value } = NEA_STATION_FILES[product];
  return JSON.stringify({
    code: 0,
    data: {
      stations: [{ id: 'S1', name: 'Station One', location: SINGAPORE_LOCATION }],
      readings: [{ timestamp: iso(atMs), data: [{ stationId: 'S1', value }] }],
      readingType,
      readingUnit,
    },
  });
}

export function pegelBody(atMs: number): string {
  return JSON.stringify([
    {
      shortname: 'KÖLN',
      latitude: 50.937,
      longitude: 6.963,
      agency: 'WSA RHEIN',
      water: { shortname: 'RHEIN', longname: 'RHEIN' },
      timeseries: [
        {
          shortname: 'W',
          unit: 'cm',
          currentMeasurement: { timestamp: iso(atMs), value: 312, stateMnwMhw: 'normal', stateNswHsw: 'normal' },
        },
      ],
    },
  ]);
}

export function openMeteoBody(atMs: number): string {
  return JSON.stringify({
    latitude: 52.52,
    longitude: 13.41,
    daily_units: { time: 'iso8601', temperature_2m_max: '°C', temperature_2m_min: '°C' },
    daily: { time: [iso(atMs).slice(0, 10)], temperature_2m_max: [4.1], temperature_2m_min: [-0.5] },
  });
}

/** Each feed's own index address. An index is believed to be empty only when its link is the feed's own. */
export const CAP_INDEX_LINKS = {
  ar: 'https://ssl.smn.gob.ar/CAP/AR.php',
  tc: 'https://cap-sources.s3.amazonaws.com/tc-gov-en/rss.xml',
} as const;

export function capItem(feed: keyof typeof CAP_INDEX_LINKS, atMs: number): string {
  const link = new URL('warning-1.xml', CAP_INDEX_LINKS[feed]).href;
  const pubDate = new Date(atMs).toUTCString();
  return `<item><title>Warning</title><link>${link}</link><guid>warning-1</guid><pubDate>${pubDate}</pubDate></item>`;
}

export const capIndexBody = (link: string, items = ''): string =>
  '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Latest alerts</title>' +
  `<link>${link}</link><description>Latest alerts</description>${items}</channel></rss>`;

/** NVE's list of avalanche regions: 24 of type A and 22 of type B, as on 2026-12-26. It has no time. */
export function nveRegionsBody(): string {
  return JSON.stringify(
    Array.from({ length: 46 }, (_, i) => {
      const west = 5 + i * 0.5;
      return {
        Id: 3001 + i,
        Name: i === 0 ? 'Station One' : `Region ${i}`,
        TypeId: i < 24 ? 10 : 20,
        TypeName: i < 24 ? 'A' : 'B',
        Polygon: [`60,${west} 60,${west + 0.4} 60.4,${west + 0.4} 60,${west}`],
      };
    })
  );
}
