/**
 * get_alerts (NOAA arm): a cancellation or an update says so, decided by `messageType` alone (G77).
 *
 * NWS re-issues a cancelled alert under the same event name and keeps the cancelled alert's CAP
 * severity, so a `Severe / Past / Observed / Monitor` cancellation rendered as 🟠 looked like a live
 * severe alert. A cancellation now takes ✖️, ` — cancelled` and a one-line note, and sorts after every
 * live alert; an update takes ` (update)`. On `active_only: false` the header counts all alerts and
 * names the cancellations; on the active path it is unchanged.
 *
 * The fixture (tests/fixtures/nws-alerts-message-type.json) holds five records copied from live
 * `api.weather.gov/alerts?message_type=…&limit=…` bodies of 2026-12-06T03:33Z, fetched with the
 * service's User-Agent and Accept headers: two Buffalo High Wind Watch cancellations
 * (Severe/Past/Observed/Monitor, equal severity), a Grand Rapids Gale Warning (live Alert, Moderate),
 * a Buffalo Small Craft Advisory (Update, Minor) and a Tulsa Tornado Warning cancellation
 * (Minor/Past/Observed/AllClear). The NOAA renderer has no recency guard, so no clock freeze.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

// The literal lock stubs the time formatter, so it depends on no locale or ICU version (G75).
// Every other case renders times through the real formatter.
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
  readFileSync(new URL('../fixtures/nws-alerts-message-type.json', import.meta.url), 'utf8')
) as Fixture;
const [JEFFERSON_CANCEL, GALE_ALERT, SCA_UPDATE, TORNADO_CANCEL, CHAUTAUQUA_CANCEL] = fixture.features as [
  FixtureAlert,
  FixtureAlert,
  FixtureAlert,
  FixtureAlert,
  FixtureAlert,
];

const DETAILS = ['summary', 'standard', 'full'] as const;
const NOTE = '*This NWS message cancels the alert. It is no longer in effect.*';
const MARKERS = ['🔴', '🟠', '🟡', '🔵', '⚪'];

function noaaStub(features: FixtureAlert[]): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [{ properties: { timeZone: 'America/New_York' } }] })),
    getAlerts: vi.fn(async () => ({ updated: fixture.updated, features })),
  } as unknown as NOAAService;
}

/** `messageType` absent when `messageType` is the string 'delete'. */
function relabel(alert: FixtureAlert, messageType: unknown): FixtureAlert {
  const properties = { ...alert.properties };
  if (messageType === 'delete') {
    delete properties.messageType;
  } else {
    properties.messageType = messageType;
  }
  return { properties };
}

async function render(
  features: FixtureAlert[],
  opts: { detail?: string; active_only?: boolean } = {}
): Promise<string> {
  const args: Record<string, unknown> = { latitude: 42.89, longitude: -78.88 };
  if (opts.detail !== undefined) args.detail = opts.detail;
  if (opts.active_only !== undefined) args.active_only = opts.active_only;
  const result = await handleGetAlerts(
    args,
    noaaStub(features),
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return result.content[0].text;
}

const EVENT_LINE = /^(?:🔴|🟠|🟡|🔵|⚪|✖️) \*\*.*$/gmu;

/** Every event line, in render order. */
function eventLines(text: string): string[] {
  return text.match(EVENT_LINE) ?? [];
}

/** Every `**Area:**` value, in render order (the two Buffalo cancellations share an event name). */
function areas(text: string): string[] {
  return [...text.matchAll(/^\*\*Area:\*\* (.*)$/gm)].map((m) => m[1]);
}

/**
 * The block of the alert whose event line is `eventLine` (whole line) and whose area is `area`: from
 * the event line to the next event line or the footer, so assertions never read another alert (G62).
 */
function blockOf(text: string, eventLine: string, area: string): string {
  const starts = [...text.matchAll(EVENT_LINE)].map((m) => m.index ?? -1);
  const footer = Math.min(
    ...[text.indexOf('*Showing '), text.lastIndexOf('---\n*Data source')].filter((i) => i >= 0)
  );
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i];
    const end = i + 1 < starts.length ? starts[i + 1] : footer;
    const block = text.slice(start, end);
    if (block.startsWith(`${eventLine}\n`) && block.includes(`\n**Area:** ${area}\n`)) {
      return block;
    }
  }
  throw new Error(`no block for ${eventLine} / ${area}`);
}

/** A block without its event line (and, for a cancellation, the note under it). */
function belowSeparator(block: string): string {
  const i = block.indexOf('\n---\n');
  expect(i).toBeGreaterThan(0);
  return block.slice(i);
}

/** The one header line (⚠️ / ✅). */
function headerLine(text: string): string {
  const lines = text.split('\n').filter((l) => l.startsWith('⚠️ ') || l.startsWith('✅ '));
  expect(lines).toHaveLength(1);
  return lines[0];
}

const area = (alert: FixtureAlert): string => alert.properties.areaDesc as string;

afterEach(() => {
  tz.stub = false;
});

describe('NOAA cancellation block', () => {
  for (const detail of DETAILS) {
    it(`a Severe/Monitor cancellation opens with ✖️, "— cancelled" and the note at ${detail}`, async () => {
      const text = await render([JEFFERSON_CANCEL, GALE_ALERT], { detail });
      const block = blockOf(text, '✖️ **High Wind Watch** — cancelled', area(JEFFERSON_CANCEL));

      expect(block.startsWith(`✖️ **High Wind Watch** — cancelled\n\n${NOTE}\n\n---\n`)).toBe(true);
      for (const marker of MARKERS) {
        expect(block).not.toContain(marker);
      }
      expect(block).toContain('\n**Severity:** Severe | **Urgency:** Past | **Certainty:** Observed\n');
      expect(block).toContain('\n**Recommended Response:** Monitor\n');
      // The live alert beside it keeps its marker.
      expect(eventLines(text)).toContain('🟡 **Gale Warning**');
    });

    it(`a Minor/AllClear cancellation opens the same way at ${detail}`, async () => {
      const text = await render([TORNADO_CANCEL], { detail });
      const block = blockOf(text, '✖️ **Tornado Warning** — cancelled', area(TORNADO_CANCEL));

      expect(block.startsWith(`✖️ **Tornado Warning** — cancelled\n\n${NOTE}\n\n---\n`)).toBe(true);
      for (const marker of MARKERS) {
        expect(block).not.toContain(marker);
      }
      expect(block).toContain('\n**Severity:** Minor | **Urgency:** Past | **Certainty:** Observed\n');
      expect(block).toContain('\n**Recommended Response:** AllClear\n');
    });

    it(`every line below the separator is the Alert rendering at ${detail}`, async () => {
      const cancelled = await render([JEFFERSON_CANCEL], { detail });
      const asAlert = await render([relabel(JEFFERSON_CANCEL, 'Alert')], { detail });

      const cancelBlock = blockOf(cancelled, '✖️ **High Wind Watch** — cancelled', area(JEFFERSON_CANCEL));
      const alertBlock = blockOf(asAlert, '🟠 **High Wind Watch**', area(JEFFERSON_CANCEL));
      // A cancellation has no hazard that goes on after the message, so it has no note behind `Expires`.
      expect(cancelBlock).not.toContain(' (the end of this message, not of the hazard: see Ends)');
      expect(belowSeparator(cancelBlock)).toBe(belowSeparator(alertBlock).replace(' (the end of this message, not of the hazard: see Ends)', ''));
    });
  }

  it('a lowercase "cancel" is not a cancellation: it renders as a plain alert', async () => {
    const lower = await render([relabel(JEFFERSON_CANCEL, 'cancel')]);
    const asAlert = await render([relabel(JEFFERSON_CANCEL, 'Alert')]);

    expect(eventLines(lower)).toEqual(['🟠 **High Wind Watch**']);
    expect(lower).not.toContain(NOTE);
    expect(lower).toBe(asAlert);
  });
});

describe('NOAA cancellation sort (G13)', () => {
  it('a Severe cancellation given first renders after a lower-severity live alert', async () => {
    const text = await render([JEFFERSON_CANCEL, GALE_ALERT]);
    expect(eventLines(text)).toEqual(['🟡 **Gale Warning**', '✖️ **High Wind Watch** — cancelled']);
  });

  it('cancellations follow every live alert, in severity order among themselves', async () => {
    const text = await render([TORNADO_CANCEL, JEFFERSON_CANCEL, SCA_UPDATE, GALE_ALERT]);
    expect(eventLines(text)).toEqual([
      '🟡 **Gale Warning**',
      '🔵 **Small Craft Advisory** (update)',
      '✖️ **High Wind Watch** — cancelled',
      '✖️ **Tornado Warning** — cancelled',
    ]);
  });

  it('two cancellations of equal severity keep input order, both ways', async () => {
    const forward = await render([JEFFERSON_CANCEL, GALE_ALERT, CHAUTAUQUA_CANCEL]);
    expect(areas(forward)).toEqual([area(GALE_ALERT), area(JEFFERSON_CANCEL), area(CHAUTAUQUA_CANCEL)]);

    const reverse = await render([CHAUTAUQUA_CANCEL, GALE_ALERT, JEFFERSON_CANCEL]);
    expect(areas(reverse)).toEqual([area(GALE_ALERT), area(CHAUTAUQUA_CANCEL), area(JEFFERSON_CANCEL)]);
  });

  it('with no cancellation, order is by severity alone', async () => {
    const text = await render([relabel(SCA_UPDATE, 'Alert'), relabel(JEFFERSON_CANCEL, 'Alert'), GALE_ALERT]);
    expect(eventLines(text)).toEqual([
      '🟠 **High Wind Watch**',
      '🟡 **Gale Warning**',
      '🔵 **Small Craft Advisory**',
    ]);
  });
});

describe('NOAA severity lookup reads own keys only (G117)', () => {
  it('a severity of "constructor" sorts as Unknown, after Severe and Minor live alerts', async () => {
    const severe = relabel(JEFFERSON_CANCEL, 'Alert');
    const minor = relabel(SCA_UPDATE, 'Alert');
    const odd = relabel(GALE_ALERT, 'Alert');
    odd.properties.severity = 'constructor';
    const text = await render([minor, odd, severe]);
    expect(eventLines(text)).toEqual([
      '🟠 **High Wind Watch**',
      '🔵 **Small Craft Advisory**',
      '⚪ **Gale Warning**',
    ]);
  });
});

describe('NOAA update block', () => {
  for (const detail of DETAILS) {
    it(`an update carries " (update)" and its usual marker, nothing else changed, at ${detail}`, async () => {
      const updated = await render([SCA_UPDATE], { detail });
      const asAlert = await render([relabel(SCA_UPDATE, 'Alert')], { detail });

      expect(eventLines(updated)).toEqual(['🔵 **Small Craft Advisory** (update)']);
      expect(eventLines(asAlert)).toEqual(['🔵 **Small Craft Advisory**']);
      expect(updated).not.toContain(NOTE);
      const updateBlock = blockOf(updated, '🔵 **Small Craft Advisory** (update)', area(SCA_UPDATE));
      const alertBlock = blockOf(asAlert, '🔵 **Small Craft Advisory**', area(SCA_UPDATE));
      expect(belowSeparator(updateBlock)).toBe(belowSeparator(alertBlock));
      expect(updated.replace('🔵 **Small Craft Advisory** (update)\n', '🔵 **Small Craft Advisory**\n')).toBe(asAlert);
    });
  }
});

describe('NOAA plain alerts stay byte-identical', () => {
  const ALL = [JEFFERSON_CANCEL, GALE_ALERT, SCA_UPDATE, TORNADO_CANCEL, CHAUTAUQUA_CANCEL];

  for (const detail of DETAILS) {
    for (const active_only of [true, false]) {
      it(`Alert, Ack, Error, absent and null render alike at ${detail}, active_only ${active_only}`, async () => {
        const reports = await Promise.all(
          ['Alert', 'Ack', 'Error', 'delete', null].map((type) =>
            render(ALL.map((alert) => relabel(alert, type)), { detail, active_only })
          )
        );
        for (const report of reports.slice(1)) {
          expect(report).toBe(reports[0]);
        }
        // Constructs, not words: the Tornado Warning's own description says "cancelled" (G62).
        expect(reports[0]).not.toContain('✖️');
        expect(reports[0]).not.toContain('** (update)\n');
        expect(reports[0]).not.toContain('** — cancelled\n');
        expect(reports[0]).not.toContain(NOTE);
      });
    }
  }

  // Captured on the unmodified tree (feat/nws-alert-message-type @ ee168362, handler as on main
  // @ 3449576d) with the stub above: the five records relabelled Alert, default detail and path.
  const LOCK_ALL_ALERT_STANDARD =
    "# Weather Alerts\n\n**Location:** 42.8900, -78.8800\n**Status:** Active alerts only\n**Updated:** <2026-12-06T03:32:56+00:00 @ America/New_York>\n\n⚠️ **5 active alerts found**\n\n🟠 **High Wind Watch**\n\n---\n**Headline:** The High Wind Watch has been replaced. Please see the latest information from NWS Buffalo NY on this developing situation.\n\n**Severity:** Severe | **Urgency:** Past | **Certainty:** Observed\n**Area:** Jefferson\n**Effective:** <2026-12-05T12:44:00-05:00 @ America/New_York>\n**Expires:** <2026-12-05T12:59:06-05:00 @ America/New_York> (the end of this message, not of the hazard: see Ends)\n**Onset:** <2026-12-06T19:00:00-05:00 @ America/New_York>\n**Ends:** <2026-12-07T07:00:00-05:00 @ America/New_York>\n\n**Instructions:**\n```\nAvoid being outside in forested areas and around trees. If possible,\nremain in the lower levels of your home during the windstorm, and\navoid windows. Use caution if you must drive.\n```\n\n**Recommended Response:** Monitor\n**Sender:** NWS Buffalo NY\n\n🟠 **High Wind Watch**\n\n---\n**Headline:** The High Wind Watch has been replaced. Please see the latest information from NWS Buffalo NY on this developing situation.\n\n**Severity:** Severe | **Urgency:** Past | **Certainty:** Observed\n**Area:** Chautauqua; Southern Erie\n**Effective:** <2026-12-05T12:44:00-05:00 @ America/New_York>\n**Expires:** <2026-12-05T12:59:06-05:00 @ America/New_York> (the end of this message, not of the hazard: see Ends)\n**Onset:** <2026-12-06T13:00:00-05:00 @ America/New_York>\n**Ends:** <2026-12-07T01:00:00-05:00 @ America/New_York>\n\n**Instructions:**\n```\nAvoid being outside in forested areas and around trees. If possible,\nremain in the lower levels of your home during the windstorm, and\navoid windows. Use caution if you must drive.\n```\n\n**Recommended Response:** Monitor\n**Sender:** NWS Buffalo NY\n\n🟡 **Gale Warning**\n\n---\n**Headline:** Gale Warning issued December 5 at 10:28PM EST until December 7 at 7:00AM EST by NWS Grand Rapids MI\n\n**Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely\n**Area:** St Joseph to South Haven MI; South Haven to Holland MI; Holland to Grand Haven MI; Grand Haven to Whitehall MI; Whitehall to Pentwater MI; Pentwater to Manistee MI\n**Effective:** <2026-12-05T22:28:00-05:00 @ America/New_York>\n**Expires:** <2026-12-06T06:30:00-05:00 @ America/New_York> (the end of this message, not of the hazard: see Ends)\n**Onset:** <2026-12-06T19:00:00-05:00 @ America/New_York>\n**Ends:** <2026-12-07T07:00:00-05:00 @ America/New_York>\n\n**Instructions:**\n```\nMariners should alter plans to avoid these hazardous conditions.\nRemain in port, seek safe harbor, alter course, and/or secure the\nvessel for hazardous conditions.\n```\n\n**Recommended Response:** Avoid\n**Sender:** NWS Grand Rapids MI\n\n🔵 **Small Craft Advisory**\n\n---\n**Headline:** Small Craft Advisory issued December 5 at 9:49PM EST until December 6 at 7:00AM EST by NWS Buffalo NY\n\n**Severity:** Minor | **Urgency:** Expected | **Certainty:** Likely\n**Area:** Hamlin Beach to Sodus Bay NY\n**Effective:** <2026-12-05T21:49:00-05:00 @ America/New_York>\n**Expires:** <2026-12-06T06:00:00-05:00 @ America/New_York> (the end of this message, not of the hazard: see Ends)\n**Ends:** <2026-12-06T07:00:00-05:00 @ America/New_York>\n\n**Instructions:**\n```\nMariners should alter plans to avoid these hazardous conditions.\nRemain in port, seek safe harbor, alter course, and/or secure the\nvessel for hazardous conditions.\n```\n\n**Recommended Response:** Avoid\n**Sender:** NWS Buffalo NY\n\n🔵 **Tornado Warning**\n\n---\n**Headline:** The Tornado Warning has been cancelled.\n\n**Severity:** Minor | **Urgency:** Past | **Certainty:** Observed\n**Area:** McIntosh, OK\n**Effective:** <2026-12-05T21:32:00-06:00 @ America/New_York>\n**Expires:** <2026-12-05T21:47:16-06:00 @ America/New_York> (the end of this message, not of the hazard: see Ends)\n**Ends:** <2026-12-05T22:00:00-06:00 @ America/New_York>\n\n**Recommended Response:** AllClear\n**Sender:** NWS Tulsa OK\n\n*Showing standard detail. Use detail=\"full\" for complete alert descriptions.*\n\n---\n*Data source: NOAA National Weather Service*\n";

  it('the all-Alert report equals the pre-change render, byte for byte', async () => {
    tz.stub = true;
    const text = await render(ALL.map((alert) => relabel(alert, 'Alert')));
    expect(text).toBe(LOCK_ALL_ALERT_STANDARD);
  });
});

describe('NOAA header, active_only: false', () => {
  it('counts every record and names the cancellations', async () => {
    const text = await render([JEFFERSON_CANCEL, GALE_ALERT, SCA_UPDATE, TORNADO_CANCEL], { active_only: false });
    expect(text).toContain('**Status:** All alerts\n');
    expect(text).toContain('\n\n⚠️ **4 alerts found** (2 cancelled)\n\n🟡 **Gale Warning**\n');
    expect(headerLine(text)).toBe('⚠️ **4 alerts found** (2 cancelled)');
    expect(headerLine(text)).not.toContain('active');
  });

  it('no parenthesis with no cancellation', async () => {
    const text = await render([GALE_ALERT, SCA_UPDATE], { active_only: false });
    expect(text).toContain('\n\n⚠️ **2 alerts found**\n\n🟡 **Gale Warning**\n');
    expect(headerLine(text)).toBe('⚠️ **2 alerts found**');
  });

  it('singular for one alert', async () => {
    const text = await render([GALE_ALERT], { active_only: false });
    expect(text).toContain('\n\n⚠️ **1 alert found**\n\n🟡 **Gale Warning**\n');
    expect(headerLine(text)).toBe('⚠️ **1 alert found**');
  });

  it('singular for one cancellation', async () => {
    const text = await render([JEFFERSON_CANCEL], { active_only: false });
    expect(text).toContain('\n\n⚠️ **1 alert found** (1 cancelled)\n\n✖️ **High Wind Watch** — cancelled\n');
  });

  it('all cancelled', async () => {
    const text = await render([JEFFERSON_CANCEL, TORNADO_CANCEL], { active_only: false });
    expect(text).toContain('\n\n⚠️ **2 alerts found** (2 cancelled)\n\n✖️ **High Wind Watch** — cancelled\n');
    expect(headerLine(text)).toBe('⚠️ **2 alerts found** (2 cancelled)');
  });

  it('empty: no weather alerts, second sentence unchanged', async () => {
    const text = await render([], { active_only: false });
    expect(text).toContain(
      '\n\n✅ **No weather alerts for this location.**\n\nThe area is currently clear of weather warnings, watches, and advisories.\n\n---\n'
    );
    expect(headerLine(text)).toBe('✅ **No weather alerts for this location.**');
    expect(headerLine(text)).not.toContain('active');
  });
});

describe('NOAA header, active_only: true (default) counts cancellations apart', () => {
  it('the count holds only the alerts in effect, and the block is still labelled', async () => {
    for (const args of [{}, { active_only: true }]) {
      const text = await render([JEFFERSON_CANCEL, GALE_ALERT, SCA_UPDATE, TORNADO_CANCEL], args);
      expect(text).toContain('**Status:** Active alerts only\n');
      expect(text).toContain('\n\n⚠️ **2 active alerts found**, and 2 cancelled\n\n🟡 **Gale Warning**\n');
      expect(headerLine(text)).toBe('⚠️ **2 active alerts found**, and 2 cancelled');
      expect(text).toContain(`✖️ **High Wind Watch** — cancelled\n\n${NOTE}\n\n---\n`);
    }
  });

  it('empty', async () => {
    const text = await render([]);
    expect(text).toContain(
      '\n\n✅ **No active weather alerts for this location.**\n\nThe area is currently clear of weather warnings, watches, and advisories.\n\n---\n'
    );
    expect(headerLine(text)).toBe('✅ **No active weather alerts for this location.**');
  });
});
