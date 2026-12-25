/**
 * How long the lightning client waits after the broker refuses a connection, and what a query does
 * meanwhile. mqtt.js reads `options.reconnectPeriod` when it starts its timer, so these tests read
 * that value after each event. `tests/integration/lightning-refused-connection.test.ts` measures the
 * waits of the real client.
 *
 * The real service runs over the shared fake client, from one module registry (G21), under fake
 * timers. Every wait is a literal (G160).
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createFakeMqttClient } from '../helpers/fakeMqttClient.js';

const T0 = Date.parse('2026-06-15T18:00:00.000Z');
const SEATTLE = [47.6062, -122.3321, 100, 60] as const;

async function setup(broker = '') {
  // A client that connects only when the test says so
  const client = createFakeMqttClient({ connect: 'never' });
  const mqttConnect = vi.fn<(url: string, options: Record<string, unknown>) => typeof client>(() => client);
  vi.stubEnv('BLITZORTUNG_MQTT_URL', broker);
  vi.stubEnv('LOG_LEVEL', '0');
  vi.doMock('mqtt', () => ({ default: { connect: mqttConnect } }));
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  vi.resetModules();
  const lines = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { blitzortungService: service } = await import('../../src/services/blitzortung.js');
  const { handleGetLightningActivity } = await import('../../src/handlers/lightningHandler.js');

  /** The first query, which opens the client. It ends at the first error. */
  const open = async (): Promise<{ query: Promise<unknown> }> => {
    const query = service.getLightningStrikes(...SEATTLE);
    await vi.advanceTimersByTimeAsync(1);
    expect(mqttConnect).toHaveBeenCalledTimes(1);
    return { query };
  };
  /** An error and the close that follows it, as mqtt.js emits them. Returns the wait then in force. */
  const fail = (code: number | string): number => {
    client.emit('error', Object.assign(new Error('Connection refused'), { code }));
    const wait = client.options.reconnectPeriod;
    client.emit('close');
    return wait;
  };
  const text = async (): Promise<string> =>
    (await handleGetLightningActivity(
      { latitude: SEATTLE[0], longitude: SEATTLE[1] }, {} as never, {} as never
    )).content[0].text;
  return { client, mqttConnect, service, open, fail, text, lines };
}

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('mqtt');
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the wait after a refused lightning connection', () => {
  it('doubles from 15 seconds to 10 minutes while the server is unavailable (code 3)', async () => {
    const { open, fail } = await setup();
    await open();
    expect([3, 3, 3, 3, 3, 3, 3, 3].map(fail)).toEqual([
      15_000, 30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000
    ]);
  });

  it.each([1, 2, 4, 5])('is 10 minutes at once for code %i, which time alone does not change', async code => {
    const { open, fail } = await setup();
    await open();
    expect(fail(code)).toBe(600_000);
  });

  it('stays as it is over a network error, which does not count as a refusal', async () => {
    const { open, fail } = await setup();
    await open();
    expect([fail(3), fail('ECONNREFUSED'), fail(3)]).toEqual([15_000, 15_000, 30_000]);
  });

  it('is 5 seconds again once the broker accepts, and the next refusal starts from 15 seconds', async () => {
    const { client, open, fail } = await setup();
    await open();
    expect([fail(3), fail(3)]).toEqual([15_000, 30_000]);
    client.emit('connect');
    expect(client.options.reconnectPeriod).toBe(5_000);
    client.emit('close');
    expect(client.options.reconnectPeriod).toBe(5_000);
    expect(fail(3)).toBe(15_000);
  });

  it('stays 5 seconds after a network failure, and after a numeric error that is not a refusal', async () => {
    const { client, open, fail } = await setup();
    await open();
    expect([fail('ECONNREFUSED'), fail(128), fail(0), fail(6), fail(3.5)]).toEqual(
      [5_000, 5_000, 5_000, 5_000, 5_000]
    );
    client.emit('connect');
    // On a live connection a numeric code is not the answer to a connect
    expect(fail(130)).toBe(5_000);
    client.emit('connect');
    expect(fail(3)).toBe(5_000);
  });
});

describe('the one lightning client', () => {
  it('is told to try again after a refusal, and to leave the subscriptions to the service', async () => {
    const { client, mqttConnect, open, fail } = await setup();
    await open();
    [3, 5, 'ECONNRESET', 3].forEach(fail);
    client.emit('connect');
    expect(mqttConnect).toHaveBeenCalledTimes(1);
    expect(mqttConnect.mock.calls[0][1]).toMatchObject({
      reconnectOnConnackError: true,
      resubscribe: false,
      reconnectPeriod: 5000
    });
  });

  it('is not replaced by queries during the wait, and each of them ends UNKNOWN after 30 seconds', async () => {
    const { mqttConnect, open, fail, text } = await setup();
    const { query } = await open();
    fail(5);
    await query;

    let ended = 0;
    const reports = [text(), text(), text()].map(pending => pending.finally(() => { ended += 1; }));
    await vi.advanceTimersByTimeAsync(29_900);
    expect(ended).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(ended).toBe(3);

    for (const report of await Promise.all(reports)) {
      expect(report).toContain('## ⚪ Safety Status: UNKNOWN (LIVE FEED UNAVAILABLE)');
    }
    expect(mqttConnect).toHaveBeenCalledTimes(1);
  });

  it('may report a late refusal after disconnect()', async () => {
    const { client, service, open, fail } = await setup();
    await open();
    client.emit('connect');
    await vi.advanceTimersByTimeAsync(10_000);
    await service.disconnect();
    expect(() => fail(3)).not.toThrow();
  });
});

describe.each(['false', 'true'])('the log lines of a refused connection, LOG_PII=%s', pii => {
  it('name the endpoint only where they always did, and never the text of the error', async () => {
    vi.stubEnv('LOG_PII', pii);
    const { client, open, text, lines } = await setup('mqtt://us3r-mark:pw-mark@broker-mark.example:1899');
    const { query } = await open();
    client.emit('error', Object.assign(
      new Error('Connection refused: Not authorized err-host-mark:4711 err-login-mark'), { code: 5 }
    ));
    client.emit('close');
    await query;
    const pending = text();
    await vi.advanceTimersByTimeAsync(31_000);
    const report = await pending;

    const emitted = lines.mock.calls.map(call => String(call[0]));
    // The config parser's own line at import is plain text
    const parsed = emitted.filter(line => line.startsWith('{')).map(line => JSON.parse(line) as { message: string; metadata?: Record<string, unknown> });
    const errors = parsed.filter(line => line.message === 'MQTT connection error');
    expect(errors.map(line => line.metadata)).toEqual([{ name: 'Error', code: 5 }]);
    // The endpoint is in the two lines that open the connection, in their `broker` field
    const naming = parsed.filter(line => JSON.stringify(line).includes('broker-mark'));
    expect(naming.map(line => [line.message, line.metadata?.broker])).toEqual([
      ['SECURITY: Using plaintext MQTT connection (unencrypted)', 'mqtt://broker-mark.example:1899'],
      ['Connecting to Blitzortung MQTT broker', 'mqtt://broker-mark.example:1899']
    ]);
    for (const output of [...emitted, report]) {
      expect(output).not.toMatch(/err-host-mark|4711|err-login-mark|Not authorized|us3r-mark|pw-mark/);
    }
    expect(report).not.toContain('broker-mark');
  });
});
