/**
 * get_alerts (NOAA arm): a time or a level that is missing or damaged says so (plan-alert-damaged-input T4).
 * `null` printed "Wed, Dec 31, 1969" before, and a missing level printed "undefined". A normal time prints as it
 * did: it is compared with the formatter's own output (the space before PM depends on Node, G75).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { resolveCriticalAlertBanner } from '../../src/handlers/criticalAlertBanner.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { formatInTimezoneWithZone } from '../../src/utils/timezone.js';

const ZONE = 'America/Chicago';
const WINTER = '2026-12-26T12:00:00-06:00';
const SUMMER = '2026-07-04T12:00:00-05:00';
const PROPERTIES = {
  event: 'Tornado Warning',
  severity: 'Extreme',
  urgency: 'Immediate',
  certainty: 'Observed',
  status: 'Actual',
  messageType: 'Alert',
  areaDesc: 'Jackson, MO',
  effective: '2026-12-26T11:00:00-06:00',
  expires: '2026-12-26T14:00:00-06:00'
};

const fake = (properties: Record<string, unknown>, updated?: unknown): NOAAService =>
  ({
    getStations: vi.fn(async () => ({ features: [{ properties: { timeZone: ZONE } }] })),
    getAlerts: vi.fn(async () => ({ features: [{ properties }], ...(updated === undefined ? {} : { updated }) }))
  }) as unknown as NOAAService;

async function lines(properties: Record<string, unknown>, updated?: unknown): Promise<string[]> {
  const result = await handleGetAlerts(
    { latitude: 39.0997, longitude: -94.5786 },
    fake(properties, updated),
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return result.content.map(block => block.text).join('').split('\n');
}

/** The answer when `name` holds `value`; `undefined` leaves the field out. */
const withField = (name: string, value: unknown): Promise<string[]> =>
  name === 'Updated' ? lines(PROPERTIES, value) : lines({ ...PROPERTIES, [name.toLowerCase()]: value });

const lineOf = (all: string[], name: string): string | undefined => all.find(line => line.startsWith(`**${name}:**`));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:30:00-06:00') });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the times of an NWS alert', () => {
  const ALWAYS = ['Effective', 'Expires'];
  const GUARDED = ['Updated', 'Onset', 'Ends'];
  const all = [...ALWAYS, ...GUARDED];

  it.each(ALWAYS.flatMap(name => [undefined, null, ''].map(value => ({ name, value }))))(
    '$name of $value: not given',
    async ({ name, value }) => {
      expect(lineOf(await withField(name, value), name)).toBe(`**${name}:** not given`);
    }
  );

  it.each(GUARDED.flatMap(name => [undefined, null, ''].map(value => ({ name, value }))))(
    '$name of $value: no line',
    async ({ name, value }) => {
      expect(lineOf(await withField(name, value), name)).toBeUndefined();
    }
  );

  it.each(all.flatMap(name => ['soon', 7, {}].map(value => ({ name, value }))))(
    '$name of $value: could not be read',
    async ({ name, value }) => {
      expect(lineOf(await withField(name, value), name)).toBe(`**${name}:** could not be read`);
    }
  );

  it.each(all.flatMap(name => [0, false].map(value => ({ name, value }))))(
    '$name of $value: could not be read',
    async ({ name, value }) => {
      expect(lineOf(await withField(name, value), name)).toBe(`**${name}:** could not be read`);
    }
  );

  it.each(all.flatMap(name => [WINTER, SUMMER].map(value => ({ name, value }))))(
    '$name of $value: as the formatter prints it',
    async ({ name, value }) => {
      const line = lineOf(await withField(name, value), name);
      expect(line).toBe(`**${name}:** ${formatInTimezoneWithZone(value, ZONE)}`);
      expect(line).toMatch(value === WINTER ? /2026.*12:00\sPM CST$/ : /2026.*12:00\sPM CDT$/);
    }
  );
});

describe('the levels of an NWS alert', () => {
  it.each([undefined, null])('%s: not given', async value => {
    const line = (await lines({ ...PROPERTIES, severity: value, urgency: value, certainty: value })).find(text =>
      text.startsWith('**Severity:**')
    );
    expect(line).toBe('**Severity:** not given | **Urgency:** not given | **Certainty:** not given');
  });
});

describe('an alert with nothing in it', () => {
  it('prints no 1969, no Invalid Date, no undefined and no null', async () => {
    const names = ['severity', 'urgency', 'certainty', 'effective', 'expires', 'onset', 'ends', 'event', 'areaDesc'];
    for (const properties of [{}, Object.fromEntries(names.map(name => [name, null]))]) {
      expect((await lines(properties)).join('\n')).not.toMatch(/1969|1970|Invalid Date|undefined|null/);
    }
  });
});

describe('the banner', () => {
  it('a tornado warning whose expiry is null still gives it, without an end', async () => {
    const banner = await resolveCriticalAlertBanner(
      fake({ ...PROPERTIES, expires: null }),
      { latitude: 39.0997, longitude: -94.5786, country_code: 'us' } as never,
      ZONE
    );
    expect(banner).toContain('Tornado Warning');
    expect(banner).not.toMatch(/1969|1970|Invalid Date|null|undefined/);
  });
});
