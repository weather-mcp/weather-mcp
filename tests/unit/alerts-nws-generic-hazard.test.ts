/**
 * get_alerts (NOAA arm): a generic NWS alert names its hazard below full detail.
 *
 * Six NWS events (src/utils/nwsGenericAlert.ts) name the product, not the hazard. At summary and
 * standard such an alert carries one line under its headline: NWS's own NWSheadline as
 * `**Hazard:**`, else the description's first sentence as `**From the description:**`, else none.
 *
 * The fixture holds four alerts copied from the 2026-12-05 probe bodies
 * (.devdocs/reports/row-219-sws-probe-2026-12-05/): the Shreveport SWS (NWSheadline), the first
 * Pendleton SWS (none), the Sioux Falls SWS (mixed-case NWSheadline) and the Houston/Galveston
 * Dense Fog Advisory (NWSheadline). The NOAA renderer has no recency guard, so the captured times
 * need no clock freeze (G67 checked, not triggered).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

// The four literal locks stub the time formatter, so they depend on no locale or ICU version
// (G75; Node 22/24/26 CI). Every other case renders times through the real formatter.
const tz = vi.hoisted(() => ({ stub: false }));
vi.mock('../../src/utils/timezone.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/timezone.js')>();
  return {
    ...actual,
    formatInTimezoneWithZone: (...args: Parameters<typeof actual.formatInTimezoneWithZone>): string =>
      tz.stub ? `<${args[0]} @ ${args[1]}>` : actual.formatInTimezoneWithZone(...args),
  };
});

interface FixtureAlert {
  properties: Record<string, unknown>;
}
interface Fixture {
  updated: string;
  features: FixtureAlert[];
}

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/nws-alerts-generic-hazard.json', import.meta.url), 'utf8')
) as Fixture;
const [SHREVEPORT, PENDLETON, SIOUX_FALLS, DENSE_FOG] = fixture.features as [
  FixtureAlert,
  FixtureAlert,
  FixtureAlert,
  FixtureAlert,
];

function noaaStub(features: FixtureAlert[]): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [{ properties: { timeZone: 'America/Chicago' } }] })),
    getAlerts: vi.fn(async () => ({ updated: fixture.updated, features })),
  } as unknown as NOAAService;
}

async function render(features: FixtureAlert[], detail?: string): Promise<string> {
  const args: Record<string, unknown> = { latitude: 32.35, longitude: -95.3 };
  if (detail !== undefined) {
    args.detail = detail;
  }
  const result = await handleGetAlerts(
    args,
    noaaStub(features),
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return result.content[0].text;
}

// Captured on the unmodified tree (main @ 91169ae4, branch HEAD 4469cae6) with the stub below.
const LOCK_DFA_SUMMARY =
  "# Weather Alerts\n\n**Location:** 32.3500, -95.3000\n**Status:** Active alerts only\n**Updated:** <2026-12-05T18:53:47+00:00 @ America/Chicago>\n\n⚠️ **1 active alert found**\n\n🔵 **Dense Fog Advisory**\n\n---\n**Headline:** Dense Fog Advisory issued December 5 at 12:36PM CST until December 6 at 12:00AM CST by NWS Houston/Galveston TX\n\n**Severity:** Minor | **Urgency:** Expected | **Certainty:** Likely\n**Area:** Galveston Bay; Coastal waters from High Island to Freeport TX out 20 NM\n**Effective:** <2026-12-05T12:36:00-06:00 @ America/Chicago>\n**Expires:** <2026-12-05T20:45:00-06:00 @ America/Chicago> (the end of this message, not of the hazard: see Ends)\n**Ends:** <2026-12-06T00:00:00-06:00 @ America/Chicago>\n\n**Recommended Response:** Prepare\n**Sender:** NWS Houston/Galveston TX\n\n*Showing a condensed summary. Use detail=\"full\" for complete alert descriptions.*\n\n---\n*Data source: NOAA National Weather Service*\n";
const LOCK_DFA_STANDARD =
  "# Weather Alerts\n\n**Location:** 32.3500, -95.3000\n**Status:** Active alerts only\n**Updated:** <2026-12-05T18:53:47+00:00 @ America/Chicago>\n\n⚠️ **1 active alert found**\n\n🔵 **Dense Fog Advisory**\n\n---\n**Headline:** Dense Fog Advisory issued December 5 at 12:36PM CST until December 6 at 12:00AM CST by NWS Houston/Galveston TX\n\n**Severity:** Minor | **Urgency:** Expected | **Certainty:** Likely\n**Area:** Galveston Bay; Coastal waters from High Island to Freeport TX out 20 NM\n**Effective:** <2026-12-05T12:36:00-06:00 @ America/Chicago>\n**Expires:** <2026-12-05T20:45:00-06:00 @ America/Chicago> (the end of this message, not of the hazard: see Ends)\n**Ends:** <2026-12-06T00:00:00-06:00 @ America/Chicago>\n\n**Instructions:**\n```\nIf you must navigate, proceed with caution. Use proper fog\nsignals. Make sure all running lights are on. Remember to use\nyour radar and compass.\n```\n\n**Recommended Response:** Prepare\n**Sender:** NWS Houston/Galveston TX\n\n*Showing standard detail. Use detail=\"full\" for complete alert descriptions.*\n\n---\n*Data source: NOAA National Weather Service*\n";
const LOCK_DFA_FULL =
  "# Weather Alerts\n\n**Location:** 32.3500, -95.3000\n**Status:** Active alerts only\n**Updated:** <2026-12-05T18:53:47+00:00 @ America/Chicago>\n\n⚠️ **1 active alert found**\n\n🔵 **Dense Fog Advisory**\n\n---\n**Headline:** Dense Fog Advisory issued December 5 at 12:36PM CST until December 6 at 12:00AM CST by NWS Houston/Galveston TX\n\n**Severity:** Minor | **Urgency:** Expected | **Certainty:** Likely\n**Area:** Galveston Bay; Coastal waters from High Island to Freeport TX out 20 NM\n**Effective:** <2026-12-05T12:36:00-06:00 @ America/Chicago>\n**Expires:** <2026-12-05T20:45:00-06:00 @ America/Chicago> (the end of this message, not of the hazard: see Ends)\n**Ends:** <2026-12-06T00:00:00-06:00 @ America/Chicago>\n\n**Description:**\n```\n* WHAT...Dense fog will reduce visibility to 1 NM or less.\n\n* WHERE...Galveston Bay and Coastal waters from High Island to\nFreeport TX out 20 NM.\n\n* WHEN...Until midnight CST tonight.\n\n* IMPACTS...Low visibility will make navigation difficult.\n```\n\n**Instructions:**\n```\nIf you must navigate, proceed with caution. Use proper fog\nsignals. Make sure all running lights are on. Remember to use\nyour radar and compass.\n```\n\n**Recommended Response:** Prepare\n**Sender:** NWS Houston/Galveston TX\n\n---\n*Data source: NOAA National Weather Service*\n";
const LOCK_SHV_FULL =
  "# Weather Alerts\n\n**Location:** 32.3500, -95.3000\n**Status:** Active alerts only\n**Updated:** <2026-12-05T18:53:47+00:00 @ America/Chicago>\n\n⚠️ **1 active alert found**\n\n🟡 **Special Weather Statement**\n\n---\n**Headline:** Special Weather Statement issued December 5 at 12:45PM CST by NWS Shreveport LA\n\n**Severity:** Moderate | **Urgency:** Expected | **Certainty:** Observed\n**Area:** Smith\n**Effective:** <2026-12-05T12:45:00-06:00 @ America/Chicago>\n**Expires:** <2026-12-05T13:30:00-06:00 @ America/Chicago>\n\n**Description:**\n```\nAt 1245 PM CST, Doppler radar was tracking an intensifying shower 8\nmiles southwest of Tyler, moving north at 30 mph.\n\nHAZARD...Wind gusts up to 40 mph.\n\nSOURCE...Radar indicated.\n\nIMPACT...Gusty winds could knock down tree limbs and blow around\nunsecured objects.\n\nLocations impacted include...\nTyler, Lindale, Noonday, Winona and Red Springs.\n```\n\n**Instructions:**\n```\nMonitor the weather situation closely and be alert for threatening\nweather conditions.\n\nThis shower may intensify to a strong storm, so be certain to monitor\nlocal radio stations and available television stations for additional\ninformation and possible warnings from the National Weather Service.\n```\n\n**Recommended Response:** Execute\n**Sender:** NWS Shreveport LA\n\n---\n*Data source: NOAA National Weather Service*\n";

describe('byte-identity locks: renders that must not move', () => {
  beforeEach(() => {
    tz.stub = true;
  });
  afterEach(() => {
    tz.stub = false;
  });

  it('Dense Fog Advisory at summary', async () => {
    expect(await render([DENSE_FOG], 'summary')).toBe(LOCK_DFA_SUMMARY);
  });

  it('Dense Fog Advisory at standard', async () => {
    expect(await render([DENSE_FOG], 'standard')).toBe(LOCK_DFA_STANDARD);
  });

  it('Dense Fog Advisory at full', async () => {
    expect(await render([DENSE_FOG], 'full')).toBe(LOCK_DFA_FULL);
  });

  it('Shreveport Special Weather Statement at full', async () => {
    expect(await render([SHREVEPORT], 'full')).toBe(LOCK_SHV_FULL);
  });
});

const SHREVEPORT_HAZARD = '**Hazard:** A SHOWER WILL IMPACT CENTRAL SMITH COUNTY UNTIL 130 PM CST';
const SIOUX_FALLS_HAZARD = '**Hazard:** Fog Expected to Continue into Tonight';
const PENDLETON_EXCERPT =
  '**From the description:** Fog is beginning to push south along Oregon Highway 11 per traffic cameras, with satellite also showing areas of fog slowly pushing south from the Oregon and Washington state border.';
const SHREVEPORT_EXCERPT =
  '**From the description:** At 1245 PM CST, Doppler radar was tracking an intensifying shower 8 miles southwest of Tyler, moving north at 30 mph.';

function withProps(alert: FixtureAlert, overrides: Record<string, unknown>): FixtureAlert {
  return { properties: { ...alert.properties, ...overrides } };
}

function countOf(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe('generic NWS alert: the hazard line below full detail', () => {
  for (const detail of ['summary', 'standard'] as const) {
    it(`Shreveport SWS at ${detail}: NWSheadline as the hazard line, between the headline and severity`, async () => {
      const text = await render([SHREVEPORT], detail);
      // Pinned whole, with its spacing (G65): the line ends where the next block starts.
      expect(text).toContain(`\n${SHREVEPORT_HAZARD}\n\n**Severity:**`);
      const headlineAt = text.indexOf('**Headline:** Special Weather Statement issued December 5');
      const hazardAt = text.indexOf(SHREVEPORT_HAZARD);
      const severityAt = text.indexOf('**Severity:**');
      expect(headlineAt).toBeGreaterThan(-1);
      expect(headlineAt).toBeLessThan(hazardAt);
      expect(hazardAt).toBeLessThan(severityAt);
      expect(text).not.toContain('**From the description:** ');
    });

    it(`Pendleton SWS at ${detail}: no NWSheadline, so the labelled first sentence, never a Hazard label`, async () => {
      const text = await render([PENDLETON], detail);
      expect(text).toContain(`\n${PENDLETON_EXCERPT}\n\n**Severity:**`);
      expect(text).not.toContain('**Hazard:** ');
    });

    it(`Sioux Falls SWS at ${detail}: a mixed-case NWSheadline renders as published`, async () => {
      const text = await render([SIOUX_FALLS], detail);
      expect(text).toContain(`\n${SIOUX_FALLS_HAZARD}\n\n**Severity:**`);
    });
  }

  it('an SWS with neither NWSheadline nor a description renders exactly as a non-listed event does', async () => {
    const bare = withProps(PENDLETON, { parameters: undefined, description: '   \n ' });
    const generic = await render([bare], 'standard');
    const renamed = await render([withProps(bare, { event: 'Flood Statement' })], 'standard');
    expect(generic).not.toContain('**Hazard:** ');
    expect(generic).not.toContain('**From the description:** ');
    expect(generic).toBe(renamed.replace('**Flood Statement**', '**Special Weather Statement**'));
  });

  it('an SWS with no headline carries the line directly after the separator', async () => {
    const text = await render([withProps(SHREVEPORT, { headline: undefined })], 'summary');
    expect(text).not.toContain('**Headline:**');
    expect(text).toContain(`\n---\n${SHREVEPORT_HAZARD}\n\n**Severity:**`);
  });

  it('full: no hazard line for any fixture alert; the description fence renders instead', async () => {
    const text = await render(fixture.features, 'full');
    expect(text).not.toContain('**Hazard:** ');
    expect(text).not.toContain('**From the description:** ');
    expect(countOf(text, '**Description:**\n```\n')).toBe(4);
  });

  it('all four at standard: one line per generic alert, none for the advisory; count and order unchanged', async () => {
    const standard = await render(fixture.features, 'standard');
    const full = await render(fixture.features, 'full');
    expect(countOf(standard, SHREVEPORT_HAZARD)).toBe(1);
    expect(countOf(standard, SIOUX_FALLS_HAZARD)).toBe(1);
    expect(countOf(standard, PENDLETON_EXCERPT)).toBe(1);
    expect(countOf(standard, '**Hazard:** ')).toBe(2);
    expect(countOf(standard, '**From the description:** ')).toBe(1);
    expect(standard).not.toContain('**Hazard:** DENSE FOG ADVISORY');
    expect(standard).toContain('⚠️ **4 active alerts found**');
    const senders = (text: string): string[] => text.match(/^\*\*Sender:\*\* .*$/gm) ?? [];
    expect(senders(standard)).toEqual(senders(full));
    expect(senders(standard)).toEqual([
      '**Sender:** NWS Shreveport LA',
      '**Sender:** NWS Pendleton OR',
      '**Sender:** NWS Sioux Falls SD',
      '**Sender:** NWS Houston/Galveston TX',
    ]);
  });

  it('a listed-looking but unlisted event with NWSheadline (Rip Current Statement) gets no line', async () => {
    const text = await render([withProps(SHREVEPORT, { event: 'Rip Current Statement' })], 'standard');
    expect(text).not.toContain('**Hazard:** ');
    expect(text).not.toContain('**From the description:** ');
  });

  const malformed: Array<[string, unknown]> = [
    ['null', null],
    ['an array', []],
    ['NWSheadline as a string', { NWSheadline: 'TEXT' }],
    ['NWSheadline holding a number', { NWSheadline: [7] }],
  ];
  for (const [label, parameters] of malformed) {
    it(`malformed parameters (${label}) fall back to the excerpt, never a throw`, async () => {
      const text = await render([withProps(SHREVEPORT, { parameters })], 'standard');
      expect(text).toContain(`\n${SHREVEPORT_EXCERPT}\n\n**Severity:**`);
      expect(text).not.toContain('**Hazard:** ');
    });
  }
});
