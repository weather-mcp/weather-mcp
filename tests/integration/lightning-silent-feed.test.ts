/**
 * get_lightning_activity against a broker that accepts everything and sends nothing usable.
 *
 * The real `mqtt` client and an `aedes` broker on an ephemeral loopback port, as in
 * lightning-fixture-broker.test.ts: `BlitzortungService` reads `BLITZORTUNG_MQTT_URL` once, so the
 * broker starts and the variable is set before the first import of anything that reaches it, and this
 * file has no static import of such a module.
 *
 * Only `Date` is faked, and `performance.now` is moved with it once, so 31 minutes pass at once while every timer, the keep-alive included, stays
 * real. Each query waits for its collection window in real time; a small tool budget, which reads
 * `performance.now`, shortens that wait.
 */

import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { Aedes } from 'aedes';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type * as LightningHandlerModule from '../../src/handlers/lightningHandler.js';
import type * as BlitzortungModule from '../../src/services/blitzortung.js';
import type * as ToolBudgetModule from '../../src/utils/toolBudget.js';

const MINUTE = 60_000;
const PLACE = { latitude: 48.0, longitude: 11.0, radius: 100, timeWindow: 30 };
/** Another continent, so the report never lists it. */
const FAR = { lat: -23.5, lon: -46.6 };

let broker: Aedes;
let server: net.Server;
let handler: typeof LightningHandlerModule;
let service: typeof BlitzortungModule;
let budget: typeof ToolBudgetModule;
let watchedTopic: string | undefined;

function publish(payload: unknown): Promise<void> {
  expect(watchedTopic).toBeDefined();
  return new Promise((resolve, reject) => {
    broker.publish(
      {
        cmd: 'publish', topic: watchedTopic as string, payload: Buffer.from(JSON.stringify(payload)),
        qos: 0, retain: false, dup: false
      },
      error => (error ? reject(error) : resolve())
    );
  });
}

async function ask(budgetMs: number): Promise<{ heading: string | undefined; text: string }> {
  const result = await budget.runWithToolBudget(budgetMs, () => handler.getLightningActivity(PLACE));
  expect(result.coverage.feedUnavailable).toBe(false);
  expect(result.statistics.totalStrikes).toBe(0);
  const text = handler.formatLightningActivityResponse(result);
  return { heading: text.split('\n').find(line => line.includes('Safety Status:')), text };
}

beforeAll(async () => {
  broker = await Aedes.createBroker();
  broker.on('subscribe', (subs, client) => {
    if (client) watchedTopic ??= subs[0]?.topic.replace(/#$/, '0');
  });
  server = net.createServer(broker.handle);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  vi.stubEnv('BLITZORTUNG_MQTT_URL', `mqtt://127.0.0.1:${port}`);
  handler = await import('../../src/handlers/lightningHandler.js');
  service = await import('../../src/services/blitzortung.js');
  budget = await import('../../src/utils/toolBudget.js');
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterAll(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await service?.blitzortungService.disconnect();
  await new Promise<void>(resolve => broker.close(() => resolve()));
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs();
});

describe('get_lightning_activity against a silent broker', () => {
  it('is not SAFE until a usable strike has come in', async () => {
    // Connected and accepted, nothing sent, and watched for some seconds
    expect((await ask(5_000)).heading).toBe('## ⚪ Safety Status: UNKNOWN (JUST STARTED WATCHING)');

    // 31 minutes pass on both clocks; real time goes on from there
    const real = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => real() + 31 * MINUTE);
    vi.setSystemTime(Date.now() + 31 * MINUTE);
    const silent = await ask(1_000);
    const heading = '## ⚪ Safety Status: UNKNOWN (NO RECENT DATA)';
    expect(silent.heading).toBe(heading);
    expect(silent.text).toContain('it has sent no strike of the last 30 minutes from any area this server watches');

    // Messages with other field names
    await publish({ latitude: FAR.lat, longitude: FAR.lon, time: Date.now() * 1e6 });
    const refused = await ask(1_000);
    expect(refused.heading).toBe(heading);
    expect(refused.text).toContain('Messages arrived from the live lightning feed, but none was a usable strike');

    // Control: what this broker sends does arrive, and a usable strike is enough for a plain SAFE
    await publish({ ...FAR, time: Date.now() * 1e6 });
    expect((await ask(1_000)).heading).toBe('## 🟢 Safety Status: SAFE');
  }, 30_000);
});
