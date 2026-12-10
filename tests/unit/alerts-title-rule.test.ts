/**
 * A title line must never sit directly above a `---` line (setext heading) on any alert path.
 *
 * In CommonMark a `---` line right under a paragraph line is a setext H2 underline, not a
 * thematic break. Each alert block is a bold title and then a rule, and the NOAA all-clear
 * sentence is followed by the footer rule: all of those need a blank line between the two.
 *
 * Every case renders through the handler entry (G45) with plain service fakes, and asserts
 * two things: no `---` line follows a non-blank line anywhere in the output, and a positive
 * control on the exact lines of the block itself (G96, G10), so a fixture that renders no
 * alert cannot pass the first assertion on nothing.
 */

import { describe, it, expect, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { walkMarkdown } from '../helpers/markdownFences.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import type { NationalCapWarning } from '../../src/types/cap.js';
import type { GeoMetAlertFeature } from '../../src/types/geomet.js';
import type { GoogleWeatherAlert } from '../../src/types/googleWeather.js';

const KANSAS_CITY = { latitude: 39.1, longitude: -94.6 };
const BERLIN = { latitude: 52.52, longitude: 13.405 };
const NEW_DELHI = { latitude: 28.61, longitude: 77.21 };
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
const SYDNEY = { latitude: -33.87, longitude: 151.21 };

const RING_AROUND_DELHI: Array<[number, number]> = [
  [28.0, 77.0],
  [28.0, 78.0],
  [29.0, 78.0],
  [29.0, 77.0],
  [28.0, 77.0]
];

const emptyStore = { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore;
const emptyGeocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;

function noaaFake(properties: ReadonlyArray<Record<string, unknown>>): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [{ properties: { timeZone: 'America/Chicago' } }] })),
    getAlerts: vi.fn(async () => ({
      updated: '2026-12-03T00:00:00Z',
      features: properties.map(p => ({ properties: p }))
    }))
  } as unknown as NOAAService;
}

function nominatimFake(country: string): NominatimService {
  return { reverseCountry: vi.fn(async () => country) } as unknown as NominatimService;
}

function meteoAlarmFake(warnings: MeteoAlarmWarning[]): MeteoAlarmService {
  return { getWarnings: vi.fn(async () => warnings) } as unknown as MeteoAlarmService;
}

function nationalCapFake(warnings: NationalCapWarning[]): NationalCapService {
  return {
    getWarnings: vi.fn(async () => ({
      warnings,
      unavailableCount: 0,
      polygonUnavailableCount: 0,
      indexTrimmed: false
    }))
  } as unknown as NationalCapService;
}

function geoMetFake(features: GeoMetAlertFeature[]): GeoMetService {
  return { getAlerts: vi.fn(async () => features) } as unknown as GeoMetService;
}

function googleFake(alerts: GoogleWeatherAlert[]): GoogleWeatherService {
  return {
    isKeyAvailable: vi.fn(() => true),
    getPublicAlerts: vi.fn(async () => ({ alerts, covered: true }))
  } as unknown as GoogleWeatherService;
}

async function textOf(promise: Promise<{ content: Array<{ type: string; text: string }> }>): Promise<string> {
  return (await promise).content[0].text;
}

// ---------------------------------------------------------------------------
// One render per path; `alerting` false renders the path's zero-alert answer
// ---------------------------------------------------------------------------

function noaaAlert(): Record<string, unknown> {
  return {
    event: 'Wind Advisory',
    severity: 'Minor',
    urgency: 'Expected',
    certainty: 'Likely',
    headline: 'Wind Advisory in effect',
    areaDesc: 'Somewhere',
    effective: '2026-12-03T00:00:00Z',
    expires: '2026-12-04T00:00:00Z',
    description: 'Gusty wind.',
    instruction: 'Secure loose objects.',
    response: 'Prepare',
    senderName: 'NWS Kansas City'
  };
}

function renderNoaa(alerting: boolean): Promise<string> {
  return textOf(
    handleGetAlerts({ ...KANSAS_CITY, detail: 'standard' }, noaaFake(alerting ? [noaaAlert()] : []), emptyStore, emptyGeocoding)
  );
}

function renderMeteoAlarm(alerting: boolean): Promise<string> {
  const warnings: MeteoAlarmWarning[] = alerting
    ? [{ identifier: 'w-1', references: [], areaDesc: [], event: 'Heat Warning', severity: 'Moderate' }]
    : [];
  return textOf(
    handleGetAlerts(
      { ...BERLIN, detail: 'standard' },
      noaaFake([]),
      emptyStore,
      emptyGeocoding,
      meteoAlarmFake(warnings),
      undefined,
      nominatimFake('de')
    )
  );
}

function renderNationalCap(alerting: boolean): Promise<string> {
  const warnings: NationalCapWarning[] = alerting
    ? [
        {
          identifier: 'IN-M1',
          status: 'Actual',
          msgType: 'Alert',
          references: [],
          event: 'Heavy Rainfall Warning',
          severity: 'Severe',
          urgency: 'Expected',
          certainty: 'Likely',
          sent: '2026-08-23T06:00:00+05:30',
          expires: '2026-08-23T18:00:00+05:30',
          headline: 'Heavy rainfall expected',
          description: 'Widespread heavy rain.',
          instruction: 'Avoid low-lying areas.',
          senderName: 'IMD',
          areaDesc: ['Somewhere'],
          polygons: [RING_AROUND_DELHI],
          countryCode: 'in'
        }
      ]
    : [];
  return textOf(
    handleGetAlerts(
      { ...NEW_DELHI, detail: 'standard' },
      noaaFake([]),
      emptyStore,
      emptyGeocoding,
      undefined,
      undefined,
      nominatimFake('in'),
      undefined,
      nationalCapFake(warnings)
    )
  );
}

function renderGeoMet(alerting: boolean): Promise<string> {
  const features: GeoMetAlertFeature[] = alerting
    ? [
        {
          type: 'Feature',
          properties: {
            alert_type: 'warning',
            alert_name_en: 'Snowfall Warning',
            feature_name_en: 'Toronto',
            province: 'ON',
            risk_colour_en: 'yellow',
            confidence_en: 'high',
            publication_datetime: '2026-12-03T12:00:00Z',
            event_end_datetime: '2026-12-04T12:00:00Z',
            alert_text_en: 'Snow is expected.'
          }
        }
      ]
    : [];
  return textOf(
    handleGetAlerts(
      { ...TORONTO, detail: 'standard' },
      noaaFake([]),
      emptyStore,
      emptyGeocoding,
      undefined,
      geoMetFake(features),
      nominatimFake('ca')
    )
  );
}

function renderGoogle(alerting: boolean): Promise<string> {
  const alerts: GoogleWeatherAlert[] = alerting
    ? [{ alertTitle: 'Bushfire Warning', eventType: 'BUSHFIRE', areaName: 'Somewhere', description: 'Fire nearby.' }]
    : [];
  return textOf(
    handleGetAlerts(
      { ...SYDNEY, detail: 'standard' },
      noaaFake([]),
      emptyStore,
      emptyGeocoding,
      undefined,
      undefined,
      nominatimFake('au'),
      googleFake(alerts)
    )
  );
}

function renderSummary(alerting: boolean): Promise<string> {
  return textOf(
    handleGetWeatherSummary(
      { ...KANSAS_CITY, include: ['alerts'], detail: 'standard' },
      noaaFake(alerting ? [noaaAlert()] : []),
      {} as never,
      {} as never,
      emptyStore,
      emptyGeocoding,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true
    )
  );
}

// ---------------------------------------------------------------------------
// The assertions
// ---------------------------------------------------------------------------

const SETEXT_RULE = /^ {0,3}-{2,}[ \t]*$/;

/**
 * Every `---` line that directly follows a non-blank line, as a pair for the failure message.
 * Two rules. A line inside a fence (its opening and closing lines included) is quoted agency
 * text, not Markdown structure, so neither half of a pair may be fenced. A fence that never
 * closes is reported as one more entry, because the guard cannot have read what follows it.
 */
function setextPairs(text: string): string[] {
  const { lines, fences, unclosed } = walkMarkdown(text);
  const pairs: string[] = [];
  for (let i = 1; i < lines.length; i++) {
    const above = lines[i - 1];
    const rule = lines[i];
    if (!above.fenced && !rule.fenced && SETEXT_RULE.test(rule.text) && above.text.trim() !== '') {
      pairs.push(`${JSON.stringify(above.text)} then ${JSON.stringify(rule.text)}`);
    }
  }
  if (unclosed) {
    pairs.push(`unclosed fence after ${JSON.stringify(fences[fences.length - 1]?.prevLine ?? '')}`);
  }
  return pairs;
}

/** The two lines after the first exact match of `line`. */
function after(text: string, line: string): string[] {
  const lines = text.split('\n');
  const at = lines.indexOf(line);
  expect(at, `line ${JSON.stringify(line)} is in the output`).toBeGreaterThanOrEqual(0);
  return lines.slice(at + 1, at + 3);
}

const ALERTING: ReadonlyArray<{ name: string; render: () => Promise<string>; title: string }> = [
  { name: 'NOAA', render: () => renderNoaa(true), title: '🔵 **Wind Advisory**' },
  { name: 'MeteoAlarm', render: () => renderMeteoAlarm(true), title: '🟡 **Heat Warning**' },
  { name: 'national CAP', render: () => renderNationalCap(true), title: '🟠 **Heavy Rainfall Warning**' },
  { name: 'GeoMet', render: () => renderGeoMet(true), title: '🔶 **Snowfall Warning** (warning)' },
  { name: 'Google fallback', render: () => renderGoogle(true), title: '⚪ **Bushfire Warning**' },
  { name: 'get_weather_summary (NOAA)', render: () => renderSummary(true), title: '🔵 **Wind Advisory**' }
];

describe('an alert title is followed by a blank line, then its rule', () => {
  it.each(ALERTING)('$name', async ({ render, title }) => {
    const text = await render();
    expect(after(text, title)).toEqual(['', '---']);
    expect(setextPairs(text)).toEqual([]);
  });
});

const ZERO: ReadonlyArray<{ name: string; render: () => Promise<string>; clear: string }> = [
  { name: 'NOAA', render: () => renderNoaa(false), clear: '✅ **No active weather alerts for this location.**' },
  { name: 'MeteoAlarm', render: () => renderMeteoAlarm(false), clear: '✅ **No active weather alerts for Germany.**' },
  { name: 'national CAP', render: () => renderNationalCap(false), clear: '✅ **No active weather alerts for your location in India.**' },
  { name: 'GeoMet', render: () => renderGeoMet(false), clear: '✅ **No active weather alerts for this area.**' },
  { name: 'Google fallback', render: () => renderGoogle(false), clear: '✅ **No active weather alerts found for this location via the Google Weather API.**' },
  { name: 'get_weather_summary (NOAA)', render: () => renderSummary(false), clear: '✅ **No active weather alerts for this location.**' }
];

describe('a zero-alert answer has no setext shape either', () => {
  it.each(ZERO)('$name', async ({ render, clear }) => {
    const text = await render();
    expect(text.split('\n').some(line => line === clear), `the all-clear line ${clear} is rendered`).toBe(true);
    expect(setextPairs(text)).toEqual([]);
  });
});

describe('the setext scan reads fences', () => {
  it('a fenced instruction that holds a --- line under text passes', async () => {
    const instruction = 'Move indoors.\n---\nStay away from windows.';
    const text = await textOf(
      handleGetAlerts({ ...KANSAS_CITY, detail: 'standard' }, noaaFake([{ ...noaaAlert(), instruction }]), emptyStore, emptyGeocoding)
    );
    expect(text).toContain(`**Instructions:**\n\`\`\`\n${instruction}\n\`\`\`\n`);
    expect(setextPairs(text)).toEqual([]);
  });

  it('an unfenced --- under text is reported, alone and after a closed fence', () => {
    expect(setextPairs('Title\n---\n')).toEqual(['"Title" then "---"']);
    expect(setextPairs('```\nquoted\n```\n\nTitle\n---\n')).toEqual(['"Title" then "---"']);
    for (const eol of ['\n', '\r\n', '\r']) {
      expect(setextPairs(['```', 'quoted', '```', 'Title', '---', ''].join(eol)), JSON.stringify(eol)).toEqual(['"Title" then "---"']);
    }
    expect(setextPairs('```\nquoted\n````\nTitle\n---\n')).toEqual(['"Title" then "---"']);
  });

  it('a --- right after a closing fence is not a pair', () => {
    expect(setextPairs('Label\n```\nquoted\n```\n---\n')).toEqual([]);
  });

  it('an unclosed fence is reported', () => {
    expect(setextPairs('Label\n```\nquoted\n---\n')).toEqual(['unclosed fence after "Label"']);
  });
});
