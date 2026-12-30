/**
 * WIS2 messages for the tests of the station reports: the recorded ones, and copies with changed bytes and a hash
 * that fits them again, so that a test reaches what lies behind the hash.
 *
 * Recorded 2026-12-30, 03:01 to 05:36 UTC, from the Global Replay of ECCC. Core data only. Links and ids of the
 * catalogue are cut.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export interface TestMessage {
  id: string;
  type: string;
  geometry: { type: string; coordinates: number[] };
  properties: {
    datetime: string;
    pubtime: string;
    topic: string;
    wigos_station_identifier?: string;
    integrity: { method: string; value: string };
    content: { encoding: string; value: string; size: number };
  };
}
export interface TestAnswer {
  type: string;
  features: TestMessage[];
}

export function loadWis2(name: 'south-africa' | 'colombia' | 'one-per-country'): TestAnswer {
  return JSON.parse(readFileSync(new URL(`../fixtures/wis2/${name}.json`, import.meta.url), 'utf8')) as TestAnswer;
}

/** `[centre, base64 report, time, latitude, longitude, height, T, Td, RH, wind, direction]`, the values as ecCodes 2.50.2 reads them. */
export type ReportRow = [string, string, string, ...(number | null)[]];
export function loadReports(): ReportRow[] {
  return JSON.parse(readFileSync(new URL('../fixtures/wis2/reports.json', import.meta.url), 'utf8')) as ReportRow[];
}

export const bytesOf = (message: TestMessage): Buffer => Buffer.from(message.properties.content.value, 'base64');

/** The message with other report bytes and the hash of them. */
export function withBytes(message: TestMessage, bytes: Buffer): TestMessage {
  return {
    ...message,
    properties: {
      ...message.properties,
      integrity: { method: 'sha512', value: createHash('sha512').update(bytes).digest('base64') },
      content: { encoding: 'base64', value: bytes.toString('base64'), size: bytes.length }
    }
  };
}

/** Bit offset in the data and width of fields of the layout `301150 307080` in its plain form (South Africa). */
const FIELD_BITS = {
  latitude: [376, 25],
  longitude: [401, 26],
  height: [427, 17],
  temperature: [561, 16],
  dewPoint: [577, 16],
  humidity: [593, 7]
} as const;

/** A South African message with raw field values changed; `'missing'` sets every bit. */
export function withFields(
  message: TestMessage,
  fields: Partial<Record<keyof typeof FIELD_BITS, number | 'missing'>>
): TestMessage {
  const bytes = bytesOf(message);
  // Sections 0 and 1, no section 2, then the length of section 3 and the 4 bytes before the data.
  const layoutStart = 8 + bytes.readUIntBE(8, 3);
  const dataStart = (layoutStart + bytes.readUIntBE(layoutStart, 3) + 4) * 8;
  for (const [name, raw] of Object.entries(fields)) {
    const [offset, width] = FIELD_BITS[name as keyof typeof FIELD_BITS];
    const value = raw === 'missing' ? 2 ** width - 1 : raw;
    for (let i = 0; i < width; i++) {
      const bit = dataStart + offset + i;
      const mask = 1 << (7 - (bit & 7));
      const isSet = Math.floor(value / 2 ** (width - 1 - i)) % 2 === 1;
      bytes[bit >> 3] = isSet ? bytes[bit >> 3] | mask : bytes[bit >> 3] & ~mask;
    }
  }
  return withBytes(message, bytes);
}

/** A South African message whose section 1 is `count` bytes longer, which is allowed and changes no value. */
export function withLongerHeader(message: TestMessage, count: number): TestMessage {
  const bytes = bytesOf(message);
  const end = 8 + bytes.readUIntBE(8, 3);
  const longer = Buffer.concat([bytes.subarray(0, end), Buffer.alloc(count), bytes.subarray(end)]);
  longer.writeUIntBE(longer.length, 4, 3);
  longer.writeUIntBE(end - 8 + count, 8, 3);
  return withBytes(message, longer);
}

/** Raw value of a temperature field for a temperature in °C. */
export const rawTemperature = (celsius: number): number => Math.round((celsius + 273.15) * 100);
