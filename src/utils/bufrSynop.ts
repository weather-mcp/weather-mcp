/**
 * One surface weather report (SYNOP) in WMO's binary form BUFR, edition 4: the few values that the measured
 * station section needs. Pure, zero I/O.
 *
 * **This is no general BUFR reader.** It knows the layouts in `SEQUENCES`, alone or with single fields before or
 * after them, and the fields in `ELEMENTS`. Everything else gives `null`: another edition, more than one
 * station, an unknown layout or field, a length that does not fit, data left over, a read past the end. A
 * field has no name or mark of its own in the data, so a wrong width moves every later value: a partly read
 * report is never used.
 *
 * **Origin of the tables.** WMO-No. 306, Manual on Codes, Volume I.2, FM 94 BUFR, tables B and D. The scale,
 * reference value and width of each field, and the content of each sequence, were read out through ECMWF's
 * ecCodes 2.50.2 from reports of 2026-12-30 (master table versions of the reports themselves). The widths of
 * these fields are the same in all of them. `tests/unit/bufr-synop.test.ts` compares the values with ecCodes.
 *
 * **Bounds.** The report's length is bounded by the caller. Every field takes at least one bit and every
 * repeated group holds a field, so the bits of the report also bound the work.
 */

/** The first value of each field in the report, unchecked for plausibility. Absent when missing (all bits set). */
export interface SynopReport {
  /** The time in the report, milliseconds since the epoch, UTC. */
  observedAtMs: number;
  latitude?: number;
  longitude?: number;
  /** Height of the ground at the station, metres above mean sea level. */
  groundHeightM?: number;
  /** The station name's bytes. No character set is stated. */
  nameBytes?: Uint8Array;
  temperatureK?: number;
  dewPointK?: number;
  humidityPct?: number;
  windMps?: number;
  windDirectionDeg?: number;
  /** The period stated before the wind, in minutes: -10 is the mean of the 10 minutes before. */
  windPeriodMinutes?: number;
}

function expand(list: string): readonly number[] {
  return list.split(' ').map(Number);
}

/**
 * Table D: the content of each known sequence, fully written out. `1XXYYY` repeats the next XX entries YYY
 * times, and with YYY = 000 as often as the count in the field after it says. `205001` is one character of text.
 */
const SEQUENCES: ReadonlyMap<number, readonly number[]> = new Map([
  [301150, expand(
    '001125 001126 001127 001128'
  )],
  [307080, expand(
    '001001 001002 001015 002001 004001 004002 004003 004004 004005 005001 006001 007030 007031 010004 010051 ' +
    '010061 010063 010062 007004 010009 007032 012101 012103 013003 007032 020001 007032 013023 007032 020010 ' +
    '008002 020011 020013 020012 020012 020012 104000 031001 008002 020011 020012 020013 105000 031001 008002 ' +
    '020011 020012 020014 020017 008002 020054 008002 020054 008002 020054 008002 005021 007021 020012 005021 ' +
    '007021 020062 013013 012113 020003 004024 020004 020005 004024 014031 004024 014031 007032 004024 013011 ' +
    '004024 013011 007032 004024 004024 012111 004024 004024 012112 007032 002002 008021 004025 011001 011002 ' +
    '008021 004025 011043 011041 004025 011043 011041 007032 004024 002004 013033 004024 014002 014004 014016 ' +
    '014028 014029 014030 004024 014002 014004 014016 014028 014029 014030 004024 004024 012049'
  )],
  [307084, expand(
    '001001 001002 001015 002001 004001 004002 004003 004004 004005 005001 006001 007030 007031 010004 010051 ' +
    '010061 010063 010062 007004 010009 007032 012101 012103 013003 007032 020001 007032 013023 007032 020010 ' +
    '008002 020011 020013 020012 020012 020012 104000 031001 008002 020011 020012 020013 105000 031001 008002 ' +
    '020011 020012 020014 020017 008002 020054 008002 020054 008002 020054 008002 005021 007021 020012 005021 ' +
    '007021 020062 013013 012113 020055 101000 031001 205001 020003 004024 020004 020005 004024 014031 004024 ' +
    '014031 007032 004024 013011 004024 013011 007032 004024 004024 012111 004024 004024 012112 007032 002002 ' +
    '008021 004025 011001 011002 008021 004025 011043 011041 004025 011043 011041 007032 004024 002004 013033 ' +
    '004024 014002 014004 014016 014028 014029 014030 004024 014002 014004 014016 014028 014029 014030 004024 ' +
    '004024 012049'
  )],
  [307086, expand(
    '001001 001002 001015 002001 004001 004002 004003 004004 004005 005001 006001 007030 007031 010004 010051 ' +
    '010061 010063 010062 007004 010009 007032 012101 012103 013003 007032 020001 007032 013023 007032 020010 ' +
    '008002 020011 020013 020012 020012 020012 104000 031001 008002 020011 020012 020013 105000 031001 008002 ' +
    '020011 020012 020014 020017 008002 020062 013013 012113 020023 020024 020027 020054 020023 020027 020054 ' +
    '020025 020026 020027 020040 020066 020027 020021 020067 020027 020003 004024 020004 020005 004024 014031 ' +
    '004024 014031 007032 004024 013011 004024 013011 007032 004024 004024 012111 004024 004024 012112 007032 ' +
    '002002 008021 004025 011001 011002 008021 004025 011043 011041 004025 011043 011041 007032 004024 002004 ' +
    '013033 004024 014002 014004 014016 014028 014029 014030 004024 014002 014004 014016 014028 014029 014030'
  )],
  [307091, expand(
    '001101 001102 001001 001002 001015 002001 004001 004002 004003 004004 004005 005001 006001 007030 007031 ' +
    '008010 002180 002181 002182 002183 002184 002179 002186 002187 002188 002189 010004 010051 010061 010063 ' +
    '007004 010009 007032 007033 012101 012103 013003 111000 031000 007061 012130 007061 012130 007061 012130 ' +
    '007061 012130 007061 012130 007061 104000 031000 007032 007033 033041 020001 007032 007033 107000 031000 ' +
    '020031 020032 002038 022043 022001 022011 022021 104000 031000 002176 020062 002177 013013 121000 031000 ' +
    '020010 008002 020011 020012 033041 020013 008002 020011 020012 033041 020013 008002 020011 020012 033041 ' +
    '020013 008002 020011 020012 033041 020013 104000 031000 020003 004025 020004 020005 105000 031000 008021 ' +
    '004025 013155 013058 008021 108000 031000 004025 020021 020022 026020 020023 020024 020025 020026 007032 ' +
    '007033 008021 004025 011001 011002 008021 004025 011043 011041 004025 011043 011041 004025 011016 011017 ' +
    '007032 007033 004025 012111 012112 007032 004025 012112 007033 105000 031000 007032 002175 002178 004025 ' +
    '013011 007032 103000 031000 002185 004025 013033 102000 031000 004025 014031 107000 031000 004025 014002 ' +
    '014004 014016 014028 014029 014030 102000 031000 004025 013059 108000 031000 004025 008023 010004 011001 ' +
    '011002 012101 013003 008023 033005 033006'
  )],
  [307096, expand(
    '001001 001002 001015 002001 004001 004002 004003 004004 004005 005001 006001 007030 007031 001101 001102 ' +
    '008010 002180 002181 002182 002183 002184 002179 002186 002187 002188 002189 010004 010051 010061 010063 ' +
    '010062 007004 010009 007032 007033 012101 012103 013003 111000 031000 007061 012130 007061 012130 007061 ' +
    '012130 007061 012130 007061 012130 007061 104000 031000 007032 007033 033041 020001 007032 007033 107000 ' +
    '031000 020031 020032 002038 022043 022001 022011 022021 104000 031000 002176 020062 002177 013013 012113 ' +
    '107000 031000 020010 008002 020011 020013 020012 020012 020012 105000 031001 008002 020011 020012 033041 ' +
    '020013 105000 031001 008002 020011 020012 020014 020017 106000 031000 008002 020054 008002 020054 008002 ' +
    '020054 008002 105000 031000 005021 007021 020012 005021 007021 107000 031000 020003 004024 020004 020005 ' +
    '004024 020004 020005 105000 031000 008021 004025 013155 013058 008021 108000 031000 004025 020021 020022 ' +
    '026020 020023 020024 020025 020026 102000 031000 004025 013059 007032 007033 008021 004025 011001 011002 ' +
    '008021 004025 011043 011041 004025 011043 011041 004025 011043 011041 004025 011016 011017 007032 007033 ' +
    '004025 012111 012112 007032 004025 012112 007033 007032 004024 004024 012111 004024 004024 012112 113000 ' +
    '031000 007032 002175 002178 004024 013011 004024 013011 004024 013011 004024 013011 004024 013011 007032 ' +
    '107000 031000 002185 004024 002004 013033 004024 002004 013033 104000 031000 004024 014031 004024 014031 ' +
    '114000 031000 004024 014002 014004 014016 014028 014029 014030 004024 014002 014004 014016 014028 014029 ' +
    '014030 103000 031000 004024 004024 012049 108000 031000 004025 008023 010004 011001 011002 012101 013003 ' +
    '008023 033005 033006'
  )]
]);

/** Table B: the field, its decimal scale, its reference value and its width in bits. */
const ELEMENTS: ReadonlyMap<number, { scale: number; reference: number; width: number }> = new Map(
  ([
    [1001, 0, 0, 7], [1002, 0, 0, 10], [1101, 0, 0, 10], [1102, 0, 0, 30], [1125, 0, 0, 4], [1126, 0, 0, 16],
    [1127, 0, 0, 16], [2001, 0, 0, 2], [2002, 0, 0, 4], [2004, 0, 0, 4], [2038, 0, 0, 4], [2175, 0, 0, 4],
    [2176, 0, 0, 4], [2177, 0, 0, 4], [2178, 0, 0, 4], [2179, 0, 0, 4], [2180, 0, 0, 4], [2181, 0, 0, 21],
    [2182, 0, 0, 4], [2183, 0, 0, 4], [2184, 0, 0, 4], [2185, 0, 0, 4], [2186, 0, 0, 30], [2187, 0, 0, 18],
    [2188, 0, 0, 21], [2189, 0, 0, 12], [4001, 0, 0, 12], [4002, 0, 0, 4], [4003, 0, 0, 6], [4004, 0, 0, 5],
    [4005, 0, 0, 6], [4024, 0, -2048, 12], [4025, 0, -2048, 12], [5001, 5, -9000000, 25], [5021, 2, 0, 16],
    [6001, 5, -18000000, 26], [7004, -1, 0, 14], [7021, 2, -9000, 15], [7030, 1, -4000, 17], [7031, 1, -4000, 17],
    [7032, 2, 0, 16], [7033, 1, 0, 12], [7061, 2, 0, 14], [8002, 0, 0, 6], [8010, 0, 0, 5], [8021, 0, 0, 5],
    [8023, 0, 0, 6], [10004, -1, 0, 14], [10009, 0, -1000, 17], [10051, -1, 0, 14], [10061, -1, -500, 10],
    [10062, -1, -1000, 11], [10063, 0, 0, 4], [11001, 0, 0, 9], [11002, 1, 0, 12], [11016, 0, 0, 9],
    [11017, 0, 0, 9], [11041, 1, 0, 12], [11042, 1, 0, 12], [11043, 0, 0, 9], [12030, 1, 0, 12], [12049, 0, -30, 6],
    [12101, 2, 0, 16], [12102, 2, 0, 16], [12103, 2, 0, 16], [12111, 2, 0, 16], [12112, 2, 0, 16], [12113, 2, 0, 16],
    [12130, 2, 0, 16], [13003, 0, 0, 7], [13011, 1, -1, 14], [13012, 2, -2, 12], [13013, 2, -2, 16],
    [13019, 1, -1, 14], [13020, 1, -1, 14], [13023, 1, -1, 14], [13033, 1, 0, 10], [13058, 4, 0, 7],
    [13059, 0, 0, 7], [13111, 0, 0, 10], [13155, 5, -1, 16], [14002, -3, -65536, 17], [14004, -3, -65536, 17],
    [14016, -4, -16384, 15], [14018, 0, -2048, 12], [14028, -2, 0, 20], [14029, -2, 0, 20], [14030, -2, 0, 20],
    [14031, 0, 0, 11], [20001, -1, 0, 13], [20003, 0, 0, 9], [20004, 0, 0, 5], [20005, 0, 0, 5], [20010, 0, 0, 7],
    [20011, 0, 0, 4], [20012, 0, 0, 6], [20013, -1, -40, 11], [20014, -1, -40, 11], [20017, 0, 0, 4],
    [20021, 0, 0, 30], [20022, 0, 0, 4], [20023, 0, 0, 18], [20024, 0, 0, 3], [20025, 0, 0, 21], [20026, 0, 0, 4],
    [20027, 0, 0, 9], [20031, 2, 0, 7], [20032, 0, 0, 3], [20040, 0, 0, 4], [20054, 0, 0, 9], [20055, 0, 0, 4],
    [20058, -1, 0, 13], [20062, 0, 0, 5], [20066, 3, 0, 8], [20067, 3, 0, 9], [22001, 0, 0, 9], [22011, 0, 0, 6],
    [22021, 1, 0, 10], [22043, 2, 0, 15], [22061, 0, 0, 4], [26020, 0, 0, 11], [31000, 0, 0, 1], [31001, 0, 0, 8],
    [33005, 0, 0, 30], [33006, 0, 0, 3], [33041, 0, 0, 2]  ] as const).map(([field, scale, reference, width]) => [field, { scale, reference, width }])
);

/** Text fields and their length in bytes. */
const TEXT_BYTES: ReadonlyMap<number, number> = new Map([
  [1015, 20],
  [1128, 16]
]);

const FIELD = {
  name: 1015,
  year: 4001,
  month: 4002,
  day: 4003,
  hour: 4004,
  minute: 4005,
  periodMinutes: 4025,
  latitude: 5001,
  longitude: 6001,
  groundHeight: 7030,
  windDirection: 11001,
  windSpeed: 11002,
  temperature: 12101,
  dewPoint: 12103,
  humidity: 13003
} as const;

const TEXT_OPERATOR = 205001;
/** Most entries in the layout of one report (16 is the most seen). */
const MAX_DESCRIPTORS = 64;
/** The unused bits after the last field, at most: up to a whole byte, and one more to an even count. */
const MAX_PADDING_BITS = 15;

/** Ends the read. Only `decodeSynop` catches it. */
function refuse(): never {
  throw new Error('unreadable report');
}

/** An unsigned number of `count` bytes, or a refusal past the end. */
function uint(bytes: Uint8Array, at: number, count: number): number {
  if (at + count > bytes.length) refuse();
  let value = 0;
  for (let i = 0; i < count; i++) value = value * 256 + bytes[at + i];
  return value;
}

/** The layout of the report: every entry of section 3, sequences written out. */
function layoutOf(bytes: Uint8Array, start: number, end: number): number[] {
  const codes: number[] = [];
  for (let at = start; at + 1 < end; at += 2) {
    const raw = uint(bytes, at, 2);
    codes.push((raw >> 14) * 100_000 + ((raw >> 8) & 63) * 1_000 + (raw & 255));
  }
  // Some publishers fill the section with zeros.
  while (codes.length > 0 && codes[codes.length - 1] === 0) codes.pop();
  if (codes.length === 0 || codes.length > MAX_DESCRIPTORS) refuse();
  // A repeat in the report's own list counts entries before they are written out, so none may stand before a sequence.
  const lastSequence = codes.reduce((last, code, index) => (code >= 300_000 ? index : last), -1);
  if (codes.slice(0, lastSequence).some((code) => code >= 100_000 && code < 300_000)) refuse();
  return codes.flatMap((code) => (code >= 300_000 ? [...(SEQUENCES.get(code) ?? refuse())] : [code]));
}

/** Reads the data section field by field. In the compressed form of one station, a width of 0 follows each field. */
class FieldReader {
  private bit: number;
  /** The first value of each field; `null` when it is missing. */
  readonly first = new Map<number, number | null>();
  nameBytes: Uint8Array | undefined;
  /** The last period before the first wind speed. */
  windPeriod: number | null | undefined;
  private lastPeriod: number | null | undefined;

  constructor(
    private readonly bytes: Uint8Array,
    startByte: number,
    private readonly endBit: number,
    private readonly compressed: boolean
  ) {
    this.bit = startByte * 8;
  }

  get left(): number {
    return this.endBit - this.bit;
  }

  /** At most 32 bits, as a plain number. */
  private bits(width: number): number {
    if (width > this.left) refuse();
    let value = 0;
    for (let i = 0; i < width; i++, this.bit++) {
      value = value * 2 + ((this.bytes[this.bit >> 3] >> (7 - (this.bit & 7))) & 1);
    }
    return value;
  }

  private endOfField(): void {
    if (this.compressed && this.bits(6) !== 0) refuse();
  }

  /** The value of a field, `null` when missing. A field of one bit has no missing value. */
  private number(field: number): number | null {
    const element = ELEMENTS.get(field) ?? refuse();
    const raw = this.bits(element.width);
    this.endOfField();
    if (element.width > 1 && raw === 2 ** element.width - 1) return null;
    const value = raw + element.reference;
    // A division by a power of ten keeps 28357 as 283.57; a product with 0.01 would not.
    return element.scale >= 0 ? value / 10 ** element.scale : value * 10 ** -element.scale;
  }

  private text(length: number): Uint8Array {
    const text = new Uint8Array(length);
    for (let i = 0; i < length; i++) text[i] = this.bits(8);
    this.endOfField();
    return text;
  }

  read(layout: readonly number[]): void {
    for (let i = 0; i < layout.length; i++) {
      const code = layout[i];
      if (code >= 100_000 && code < 200_000) {
        const span = Math.floor(code / 1_000) % 100;
        let times = code % 1_000;
        if (times === 0) times = this.number(layout[++i] ?? refuse()) ?? refuse();
        const body = layout.slice(i + 1, i + 1 + span);
        if (span === 0 || body.length !== span) refuse();
        for (let n = 0; n < times; n++) this.read(body);
        i += span;
      } else if (code === TEXT_OPERATOR) {
        this.text(1);
      } else if (TEXT_BYTES.has(code)) {
        const text = this.text(TEXT_BYTES.get(code) ?? refuse());
        if (code === FIELD.name) this.nameBytes ??= text;
      } else {
        const value = this.number(code);
        if (code === FIELD.periodMinutes) this.lastPeriod = value;
        if (code === FIELD.windSpeed && !this.first.has(code)) this.windPeriod = this.lastPeriod;
        if (!this.first.has(code)) this.first.set(code, value);
      }
    }
  }
}

/** The instant of the report, or a refusal when a part is missing or there is no such date. */
function instantOf(first: ReadonlyMap<number, number | null>): number {
  const part = (field: number): number => first.get(field) ?? refuse();
  const [year, month, day, hour, minute] = [FIELD.year, FIELD.month, FIELD.day, FIELD.hour, FIELD.minute].map(part);
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  const back = new Date(ms);
  const isSame =
    back.getUTCFullYear() === year &&
    back.getUTCMonth() === month - 1 &&
    back.getUTCDate() === day &&
    back.getUTCHours() === hour &&
    back.getUTCMinutes() === minute;
  return isSame ? ms : refuse();
}

function readReport(bytes: Uint8Array): SynopReport {
  // Section 0: "BUFR", the length of the whole report, the edition.
  if (uint(bytes, 0, 4) !== 0x42554652 || uint(bytes, 4, 3) !== bytes.length || bytes[7] !== 4) refuse();
  const tail = bytes.length - 4;
  // Section 5: "7777".
  if (tail < 8 || uint(bytes, tail, 4) !== 0x37373737) refuse();

  let at = 8;
  const hasOptional = (uint(bytes, at + 9, 1) & 128) !== 0;
  at += uint(bytes, at, 3);
  if (hasOptional) at += uint(bytes, at, 3);

  // Section 3: how many stations, the form, the layout.
  const layoutEnd = at + uint(bytes, at, 3);
  if (layoutEnd > tail || uint(bytes, at + 4, 2) !== 1) refuse();
  const compressed = (uint(bytes, at + 6, 1) & 64) !== 0;
  const layout = layoutOf(bytes, at + 7, layoutEnd);

  // Section 4: the data, up to section 5.
  if (layoutEnd + uint(bytes, layoutEnd, 3) !== tail) refuse();
  const reader = new FieldReader(bytes, layoutEnd + 4, tail * 8, compressed);
  reader.read(layout);
  if (reader.left > MAX_PADDING_BITS) refuse();

  const { first } = reader;
  const value = (field: number): number | undefined => first.get(field) ?? undefined;
  return {
    observedAtMs: instantOf(first),
    latitude: value(FIELD.latitude),
    longitude: value(FIELD.longitude),
    groundHeightM: value(FIELD.groundHeight),
    nameBytes: reader.nameBytes,
    temperatureK: value(FIELD.temperature),
    dewPointK: value(FIELD.dewPoint),
    humidityPct: value(FIELD.humidity),
    windMps: value(FIELD.windSpeed),
    windDirectionDeg: value(FIELD.windDirection),
    windPeriodMinutes: reader.windPeriod ?? undefined
  };
}

/** The values of one report, or `null` when it is not one that this module can read whole. Never throws. */
export function decodeSynop(bytes: Uint8Array): SynopReport | null {
  try {
    return readReport(bytes);
  } catch {
    return null;
  }
}
