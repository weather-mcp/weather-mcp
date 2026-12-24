/**
 * get_alerts (NOAA arm), `active_only: false`: NWS gives at most 500 messages in one answer, the
 * newest first, so an older alert that is still in force can be missing. One line says so
 * (plan-alert-safety-leftovers D6). The number of messages decides. NWS sends a `next` link with
 * short lists too, so the link must never be read.
 */

import { describe, it, expect, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const LIMIT_LINE =
  '⚠️ *NWS sends at most 500 messages in one answer, the newest first. Older ones may be missing here, and one of them can still be in force.*\n\n';

const message = (over: Record<string, unknown> = {}): { properties: Record<string, unknown> } => ({
  properties: {
    event: 'Wind Advisory',
    severity: 'Moderate',
    status: 'Actual',
    messageType: 'Alert',
    areaDesc: 'Jackson, MO',
    ...over
  }
});
const messages = (count: number, over: Record<string, unknown> = {}): Array<ReturnType<typeof message>> =>
  Array.from({ length: count }, () => message(over));

async function ask(body: Record<string, unknown>, active_only: boolean): Promise<string> {
  const noaa = {
    getStations: vi.fn(async () => ({ features: [{ properties: { timeZone: 'America/Chicago' } }] })),
    getAlerts: vi.fn(async () => body)
  } as unknown as NOAAService;
  const result = await handleGetAlerts(
    { latitude: 39.0997, longitude: -94.5786, active_only },
    noaa,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  expect('isError' in result).toBe(false);
  return result.content.map(block => block.text).join('');
}

describe('the 500-message limit of NWS', () => {
  it.each([500, 501])('%i messages: the line, directly under the count', async count => {
    expect(await ask({ features: messages(count) }, false)).toContain(
      `⚠️ **${count} alerts found**\n\n${LIMIT_LINE}🟡 **Wind Advisory**\n`
    );
  });

  it('499 messages: no line', async () => {
    const text = await ask({ features: messages(499) }, false);
    expect(text).toContain('⚠️ **499 alerts found**\n\n🟡 **Wind Advisory**\n');
    expect(text).not.toContain('NWS sends at most');
  });

  it('500 messages, one of them cancelled: the line under that count too', async () => {
    const features = [...messages(499), message({ messageType: 'Cancel' })];
    expect(await ask({ features }, false)).toContain(`⚠️ **500 alerts found** (1 cancelled)\n\n${LIMIT_LINE}`);
  });

  it('500 messages that are all tests: the line under the tests line', async () => {
    const text = await ask({ features: messages(500, { status: 'Test' }) }, false);
    expect(text).toContain(
      'ℹ️ **Every message that NWS sent for this location is marked Test (500 messages).** ' +
        `*They are listed below. This is not an all-clear.*\n\n${LIMIT_LINE}ℹ️ **TEST, not a real alert`
    );
  });

  it('500 messages with active_only: true: no line', async () => {
    const text = await ask({ features: messages(500) }, true);
    expect(text).toContain('⚠️ **500 active alerts found**\n\n🟡');
    expect(text).not.toContain('NWS sends at most');
  });

  it('23 messages with a next link: no line, and the link is never read', async () => {
    let reads = 0;
    const pagination = {
      get next(): string {
        reads += 1;
        return 'https://api.weather.gov/alerts?limit=500&cursor=x';
      }
    };
    const text = await ask({ features: messages(23), pagination }, false);
    expect(text).toContain('⚠️ **23 alerts found**\n\n🟡');
    expect(text).not.toContain('NWS sends at most');
    expect(reads).toBe(0);
  });
});
