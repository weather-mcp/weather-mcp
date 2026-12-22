/**
 * `correctMislabelledUtc`: a warning whose `-03:00` label sits on UTC times is corrected, and only
 * when the document itself proves the fault.
 *
 * The three families have the shape of the SMN Argentina documents saved on 22 December 2026. The
 * safety rows give the same families after a repair of the feed: a correction there would end a
 * warning three hours early, which is a false all-clear. "Not corrected" is always the same object
 * (`toBe`). Every instant and limit is a literal, so a changed constant cannot move a row (G160).
 */

import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import {
  MISLABELLED_UTC_MIN_LEAD_MS,
  correctMislabelledUtc
} from '../../src/utils/capMislabelledUtc.js';
import type { NationalCapWarning } from '../../src/types/cap.js';

const LABEL = '-03:00';

/** A long time before every stamp below, so the read-time proof holds. */
const READ_EARLY = new Date('2026-11-20T00:00:00Z');
/** A long time after every stamp below, so the read-time proof does not hold. */
const READ_LATE = new Date('2027-06-01T00:00:00Z');

function warning(fields: Partial<NationalCapWarning>): NationalCapWarning {
  return {
    identifier: 'urn:oid:2.49.0.1.32.0.2026.12.22.12.12.48.65',
    sender: 'smn@smn.gob.ar',
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'Tormentas',
    areaDesc: [],
    polygons: [],
    countryCode: 'AR',
    ...fields
  };
}

interface Family {
  name: string;
  /** As SMN publishes it: UTC times with the local label. */
  wrong: Partial<NationalCapWarning>;
  /** The same warning in true local time, which is also what the correction must give. */
  local: Partial<NationalCapWarning>;
  /** The same warning labelled `Z`. */
  zulu: Partial<NationalCapWarning>;
  published: string | undefined;
  readAt: string;
}

const FAMILIES: Family[] = [
  {
    name: 'area warning',
    wrong: {
      sent: '2026-12-22T12:12:48-03:00',
      onset: '2026-12-23T21:00:00-03:00',
      expires: '2026-12-24T14:59:59-03:00'
    },
    local: {
      sent: '2026-12-22T09:12:48-03:00',
      onset: '2026-12-23T18:00:00-03:00',
      expires: '2026-12-24T11:59:59-03:00'
    },
    zulu: {
      sent: '2026-12-22T12:12:48Z',
      onset: '2026-12-23T21:00:00Z',
      expires: '2026-12-24T14:59:59Z'
    },
    published: 'Tue, 22 Dec 2026 13:00:03 GMT',
    readAt: '2026-12-22T13:22:33Z'
  },
  {
    name: 'short notice',
    wrong: { sent: '2026-12-22T13:01:00-03:00', expires: '2026-12-22T15:01:00-03:00' },
    local: { sent: '2026-12-22T10:01:00-03:00', expires: '2026-12-22T12:01:00-03:00' },
    zulu: { sent: '2026-12-22T13:01:00Z', expires: '2026-12-22T15:01:00Z' },
    published: '',
    readAt: '2026-12-22T13:22:33Z'
  },
  {
    // The read is 16 hours later, so only the `pubDate` can prove this one.
    name: 'heat warning',
    wrong: { sent: '2026-12-21T21:09:00-03:00', expires: '2026-12-22T21:09:00-03:00' },
    local: { sent: '2026-12-21T18:09:00-03:00', expires: '2026-12-22T18:09:00-03:00' },
    zulu: { sent: '2026-12-21T21:09:00Z', expires: '2026-12-22T21:09:00Z' },
    published: 'Mon, 21 Dec 2026 21:43:34 GMT',
    readAt: '2026-12-22T13:22:33Z'
  }
];

const ORIGINAL_TZ = process.env.TZ;

function restoreZone(): void {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
}

describe.each([
  { zone: 'America/Argentina/Buenos_Aires', localHour: 21 },
  { zone: 'Asia/Tokyo', localHour: 9 }
])('correctMislabelledUtc on a server in $zone', ({ zone, localHour }) => {
  beforeEach(() => {
    process.env.TZ = zone;
  });
  afterEach(restoreZone);

  it('runs in that zone', () => {
    expect(new Date('2026-12-22T00:00:00Z').getHours()).toBe(localHour);
  });

  it.each(FAMILIES)('corrects the $name as SMN publishes it', ({ wrong, local, published, readAt }) => {
    const input = warning(wrong);

    const result = correctMislabelledUtc(input, LABEL, published, new Date(readAt));

    // `sent` keeps the published text, because references name the message by it.
    expect(result).toEqual({ ...warning(local), sent: wrong.sent, issued: local.sent });
    expect('onset' in result).toBe('onset' in wrong);
    expect('effective' in result).toBe(false);
  });

  it.each(FAMILIES)('leaves the $name alone after a repair', ({ local, zulu, published, readAt }) => {
    for (const repaired of [warning(local), warning(zulu)]) {
      expect(correctMislabelledUtc(repaired, LABEL, published, new Date(readAt))).toBe(repaired);
      expect('issued' in repaired).toBe(false);
    }
  });

  it('does not read a pubDate that has no zone', () => {
    // Read in Tokyo's zone, this text is 12 hours before `sent` as labelled.
    const input = warning({
      sent: '2026-12-22T13:01:00-03:00',
      expires: '2026-12-23T13:01:00-03:00'
    });
    expect(correctMislabelledUtc(input, LABEL, 'Tue, 22 Dec 2026 13:05:00', READ_LATE)).toBe(input);
    expect(correctMislabelledUtc(input, LABEL, '2026-12-22T13:05:00', READ_LATE)).toBe(input);
    // The control: the same date with its zone is a proof.
    expect(
      correctMislabelledUtc(input, LABEL, 'Tue, 22 Dec 2026 13:05:00 GMT', READ_LATE).issued
    ).toBe('2026-12-22T10:01:00-03:00');
  });
});

describe('correctMislabelledUtc: the corrected times', () => {
  it('moves all four times over midnight, a month end and a year end', () => {
    const input = warning({
      sent: '2026-12-01T01:30:00-03:00',
      onset: '2026-12-01T02:59:59-03:00',
      effective: '2026-12-01T03:00:00-03:00',
      expires: '2027-01-01T00:15:07-03:00'
    });

    const result = correctMislabelledUtc(input, LABEL, undefined, READ_EARLY);

    expect(result.issued).toBe('2026-11-30T22:30:00-03:00');
    expect(result.onset).toBe('2026-11-30T23:59:59-03:00');
    expect(result.effective).toBe('2026-12-01T00:00:00-03:00');
    expect(result.expires).toBe('2026-12-31T21:15:07-03:00');
    expect(result.sent).toBe('2026-12-01T01:30:00-03:00');
  });

  it('does not change its input', () => {
    const input = Object.freeze(
      warning({ sent: '2026-12-22T13:01:00-03:00', expires: '2026-12-22T15:01:00-03:00' })
    );
    const before = structuredClone(input);

    const result = correctMislabelledUtc(input, LABEL, undefined, READ_EARLY);

    expect(result).not.toBe(input);
    expect(result.expires).toBe('2026-12-22T12:01:00-03:00');
    expect(input).toEqual(before);
  });

  it.each(['Z', '-0300', '-3:00', '03:00', '-24:00', ' -03:00', ''])(
    'corrects nothing for a label that is not an offset: %j',
    label => {
      const input = warning({ sent: `2026-12-22T13:01:00${label}` });
      expect(correctMislabelledUtc(input, label, undefined, READ_EARLY)).toBe(input);
    }
  );
});

describe('correctMislabelledUtc: the proofs', () => {
  // As labelled, this is 16:01:00Z.
  const NOTICE = { sent: '2026-12-22T13:01:00-03:00', expires: '2026-12-23T13:01:00-03:00' };
  const PUBLISHED_LATE = 'Tue, 22 Dec 2026 16:05:00 GMT';

  it('needs one of them', () => {
    const input = warning(NOTICE);
    expect(correctMislabelledUtc(input, LABEL, PUBLISHED_LATE, READ_LATE)).toBe(input);
    expect(correctMislabelledUtc(input, LABEL, undefined, READ_LATE)).toBe(input);
  });

  it('takes a send time ahead of the pubDate alone', () => {
    const result = correctMislabelledUtc(
      warning(NOTICE),
      LABEL,
      'Tue, 22 Dec 2026 13:05:00 GMT',
      READ_LATE
    );
    expect(result.issued).toBe('2026-12-22T10:01:00-03:00');
    expect(result.expires).toBe('2026-12-23T10:01:00-03:00');
  });

  it('takes a send time ahead of the read alone', () => {
    const readAt = new Date('2026-12-22T13:05:00Z');
    const result = correctMislabelledUtc(warning(NOTICE), LABEL, PUBLISHED_LATE, readAt);
    expect(result.issued).toBe('2026-12-22T10:01:00-03:00');
    expect(result.expires).toBe('2026-12-23T10:01:00-03:00');
  });

  it('takes the end of a six-hour period in UTC alone', () => {
    const input = warning({
      ...NOTICE,
      onset: '2026-12-23T09:00:00-03:00',
      expires: '2026-12-23T14:59:59-03:00'
    });
    const result = correctMislabelledUtc(input, LABEL, PUBLISHED_LATE, READ_LATE);
    expect(result.issued).toBe('2026-12-22T10:01:00-03:00');
    expect(result.onset).toBe('2026-12-23T06:00:00-03:00');
    expect(result.expires).toBe('2026-12-23T11:59:59-03:00');
  });

  it('has a limit of 30 minutes', () => {
    expect(MISLABELLED_UTC_MIN_LEAD_MS).toBe(1800000);
  });

  it('needs more than 30 minutes ahead of the pubDate', () => {
    const input = warning(NOTICE);
    expect(
      correctMislabelledUtc(input, LABEL, 'Tue, 22 Dec 2026 15:31:00 GMT', READ_LATE)
    ).toBe(input);
    expect(
      correctMislabelledUtc(input, LABEL, 'Tue, 22 Dec 2026 15:30:59 GMT', READ_LATE).issued
    ).toBe('2026-12-22T10:01:00-03:00');
  });

  it('needs more than 30 minutes ahead of the read', () => {
    const input = warning(NOTICE);
    expect(
      correctMislabelledUtc(input, LABEL, undefined, new Date('2026-12-22T15:31:00Z'))
    ).toBe(input);
    expect(
      correctMislabelledUtc(input, LABEL, undefined, new Date('2026-12-22T15:30:59Z')).issued
    ).toBe('2026-12-22T10:01:00-03:00');
  });

  it('does not read a pubDate that names a day that does not exist', () => {
    // `Date.parse` reads 31 February as 3 March, an hour before `sent`: a false proof.
    const input = warning({
      sent: '2027-03-03T11:00:00-03:00',
      expires: '2027-03-04T11:00:00-03:00'
    });
    const readAt = new Date('2027-03-03T14:05:00Z');
    expect(correctMislabelledUtc(input, LABEL, 'Wed, 31 Feb 2027 13:00:00 GMT', readAt)).toBe(input);
    // The control: the day that `Date.parse` makes of it is a proof.
    expect(
      correctMislabelledUtc(input, LABEL, 'Wed, 03 Mar 2027 13:00:00 GMT', readAt).issued
    ).toBe('2027-03-03T08:00:00-03:00');
  });
});

describe('correctMislabelledUtc: the period ends', () => {
  function endingAt(clock: string, onset: string | undefined): NationalCapWarning {
    return warning({
      sent: '2026-12-22T12:12:48-03:00',
      expires: `2026-12-24T${clock}-03:00`,
      ...(onset === undefined ? {} : { onset })
    });
  }
  const ONSET = '2026-12-23T21:00:00-03:00';

  it.each([
    ['02:59:59', '2026-12-23T23:59:59-03:00'],
    ['08:59:59', '2026-12-24T05:59:59-03:00'],
    ['14:59:59', '2026-12-24T11:59:59-03:00'],
    ['20:59:59', '2026-12-24T17:59:59-03:00']
  ])('an end at %s is a proof', (clock, expected) => {
    const result = correctMislabelledUtc(endingAt(clock, ONSET), LABEL, undefined, READ_LATE);
    expect(result.expires).toBe(expected);
    expect(result.issued).toBe('2026-12-22T09:12:48-03:00');
  });

  const OTHER_HOURS = Array.from({ length: 24 }, (_, hour) => hour)
    .filter(hour => ![2, 8, 14, 20].includes(hour))
    .map(hour => `${String(hour).padStart(2, '0')}:59:59`);

  it('has 20 other hours', () => {
    expect(OTHER_HOURS).toHaveLength(20);
  });

  it.each([...OTHER_HOURS, '14:59:58', '14:58:59', '14:00:00'])('an end at %s is not', clock => {
    const input = endingAt(clock, ONSET);
    expect(correctMislabelledUtc(input, LABEL, undefined, READ_LATE)).toBe(input);
  });

  it.each([undefined, ''])('an end at 14:59:59 with the onset %j is not', onset => {
    const input = endingAt('14:59:59', onset);
    expect(correctMislabelledUtc(input, LABEL, undefined, READ_LATE)).toBe(input);
  });

  it.each([
    '2026-12-24T14:59:59Z',
    '2026-12-24T14:59:59-02:00',
    '2026-12-24T14:59:59.000-03:00',
    '2026-11-31T14:59:59-03:00',
    undefined
  ])('the end %j is not a full stamp with the label, so it is not', expires => {
    const input = warning({ sent: '2026-12-22T12:12:48-03:00', onset: ONSET, expires });
    expect(correctMislabelledUtc(input, LABEL, undefined, READ_LATE)).toBe(input);
  });
});

describe('correctMislabelledUtc: times that contradict the fault', () => {
  // Both other proofs hold in every row, so only the contradiction can stop the correction.
  const OLD_PUBDATE = 'Fri, 20 Nov 2026 00:00:00 GMT';
  const read = (input: NationalCapWarning): NationalCapWarning =>
    correctMislabelledUtc(input, LABEL, OLD_PUBDATE, READ_EARLY);

  it.each(['2026-12-22T12:01:00-03:00', '2026-12-22T13:01:00-03:00'])(
    'a notice sent at 13:01:00 that ends at %s stays as published',
    expires => {
      const input = warning({ sent: '2026-12-22T13:01:00-03:00', expires });
      expect(read(input)).toBe(input);
    }
  );

  it('control: one second after its send time is no contradiction', () => {
    const input = warning({ sent: '2026-12-22T13:01:00-03:00', expires: '2026-12-22T13:01:01-03:00' });
    expect(read(input).expires).toBe('2026-12-22T10:01:01-03:00');
  });

  it.each(['05', '11', '17', '23'])('an area warning that ends at %s:59:59 stays as published', hour => {
    const input = warning({
      sent: '2026-12-22T09:12:48-03:00',
      onset: '2026-12-22T09:12:48-03:00',
      expires: `2026-12-23T${hour}:59:59-03:00`
    });
    expect(read(input)).toBe(input);
  });

  it('control: with no onset such an end is an ordinary minute', () => {
    const input = warning({ sent: '2026-12-22T09:12:48-03:00', expires: '2026-12-23T11:59:59-03:00' });
    expect(read(input).expires).toBe('2026-12-23T08:59:59-03:00');
  });

  it('control: an area period that ended before it was sent again is still corrected', () => {
    const input = warning({
      sent: '2026-12-22T15:12:48-03:00',
      onset: '2026-12-22T09:00:00-03:00',
      expires: '2026-12-22T14:59:59-03:00'
    });
    expect(read(input).expires).toBe('2026-12-22T11:59:59-03:00');
  });
});

describe('correctMislabelledUtc: a value that is not a full stamp with the label', () => {
  const NOT_FULL_STAMPS: Array<[string, string | undefined]> = [
    ['a fraction', '2026-12-22T14:59:59.000-03:00'],
    ['no seconds', '2026-12-22T14:59-03:00'],
    ['an offset with no colon', '2026-12-22T14:59:59-0300'],
    ['a trailing space', '2026-12-22T14:59:59-03:00 '],
    ['a leading space', ' 2026-12-22T14:59:59-03:00'],
    ['another offset', '2026-12-22T14:59:59-02:00'],
    ['Zulu time', '2026-12-22T14:59:59Z'],
    ['a day that does not exist', '2026-11-31T14:59:59-03:00'],
    ['hour 24', '2026-12-22T24:00:00-03:00'],
    ['minute 60', '2026-12-22T14:60:00-03:00'],
    ['second 60', '2026-12-22T14:59:60-03:00'],
    ['year 0', '0000-01-01T00:00:00-03:00'],
    ['words', 'mañana'],
    ['an empty text', ''],
    ['nothing', undefined]
  ];

  it.each(NOT_FULL_STAMPS)('%s as the send time stops the correction', (_name, sent) => {
    const input = warning({
      sent,
      onset: '2026-12-23T21:00:00-03:00',
      expires: '2026-12-24T14:59:59-03:00'
    });
    expect(
      correctMislabelledUtc(input, LABEL, 'Fri, 20 Nov 2026 00:00:00 GMT', READ_EARLY)
    ).toBe(input);
  });

  it.each(NOT_FULL_STAMPS)('%s as another time stays while the rest is corrected', (_name, value) => {
    const wrong = {
      sent: '2026-12-22T12:12:48-03:00',
      onset: '2026-12-23T21:00:00-03:00',
      effective: '2026-12-22T12:15:00-03:00',
      expires: '2026-12-24T14:59:59-03:00'
    };
    const right = {
      sent: '2026-12-22T12:12:48-03:00',
      issued: '2026-12-22T09:12:48-03:00',
      onset: '2026-12-23T18:00:00-03:00',
      effective: '2026-12-22T09:15:00-03:00',
      expires: '2026-12-24T11:59:59-03:00'
    };
    for (const field of ['onset', 'effective', 'expires'] as const) {
      const input = warning({ ...wrong, [field]: value });
      expect(correctMislabelledUtc(input, LABEL, undefined, READ_EARLY)).toEqual(
        warning({ ...right, [field]: value })
      );
    }
  });
});
