/**
 * The loop of the live CPC outlook test (`tests/helpers/liveCpcAsk.ts`), offline: a fake reader and
 * a fake wait, then the real service over a stubbed adapter.
 *
 * The 5 asks and the 3,000 ms are written as numbers here on purpose (G160).
 */
import { readFileSync } from 'node:fs';
import axios, { AxiosError, type AxiosAdapter, type AxiosInstance } from 'axios';
import { describe, it, expect } from 'vitest';
import { CpcOutlookService } from '../../src/services/cpcOutlook.js';
import type { CpcOutlookLayer } from '../../src/utils/cpcOutlook.js';
import {
  askCpcLayers,
  cpcAnswersOrThrow,
  cpcNoteLines,
  cpcServiceAnswers,
  recordCpcBodies,
  type CpcAnswer,
  type CpcAskResult
} from '../helpers/liveCpcAsk.js';
import { isCpcOutlookTransportFailure } from '../helpers/liveServiceTransport.js';

const KEYS = ['6-10 temperature', '6-10 precipitation', '8-14 temperature', '8-14 precipitation'];
const [T610, P610, T814] = KEYS;

const BAD_BODY = 'error 400 "Failed to execute query."';

const good = (value: string): CpcAnswer<string> => ({ value });
const failed = (message: string): CpcAnswer<string> => ({ error: new Error(message) });
const bad = failed('Malformed CPC outlook response');
const s404 = failed('CPC outlook returned status 404');
const s503 = failed('CPC outlook returned status 503');

interface Played {
  readonly result: CpcAskResult<string>;
  readonly asked: string[][];
  readonly waits: number[];
}

/** Plays `script` (answers by layer, one entry per ask; the last one repeats). Other layers are good. */
function player(script: Record<string, CpcAnswer<string>[]>) {
  const asked: string[][] = [];
  const waits: number[] = [];
  const run = async (): Promise<Played> => {
    const result = await askCpcLayers<string>({
      ask: (openKeys) => {
        const turn = asked.length;
        asked.push([...openKeys]);
        return Promise.resolve(
          new Map(KEYS.map((key) => [key, script[key]?.[Math.min(turn, script[key].length - 1)] ?? good(key)]))
        );
      },
      wait: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
      isTransport: isCpcOutlookTransportFailure,
      lastBody: () => BAD_BODY
    });
    return { result, asked, waits };
  };
  return { run, asked, waits };
}

function thrownBy(fn: () => unknown): Error {
  try {
    fn();
  } catch (err) {
    if (err instanceof Error) return err;
  }
  throw new Error('nothing was thrown');
}

describe('askCpcLayers', () => {
  it('good at once: one ask, no wait, no note', async () => {
    const { result, asked, waits } = await player({}).run();
    expect(asked).toEqual([KEYS]);
    expect(waits).toEqual([]);
    expect(cpcNoteLines(result)).toEqual([]);
    expect(cpcAnswersOrThrow(result)).toEqual(KEYS);
  });

  it('bad, bad, good: three asks of that layer, two waits, the note', async () => {
    const { result, asked, waits } = await player({ [P610]: [bad, bad, good('late')] }).run();
    expect(asked).toEqual([KEYS, [P610], [P610]]);
    expect(waits).toEqual([3_000, 3_000]);
    expect(cpcNoteLines(result)).toEqual([
      'Live CPC outlook NOTE 6-10 precipitation: 2 unusable answers before a good one'
    ]);
    expect(cpcAnswersOrThrow(result)).toEqual([KEYS[0], 'late', KEYS[2], KEYS[3]]);
    expect([...result.good.keys()]).toEqual(KEYS);
  });

  it('five bad: five asks, four waits, red with the code and the text', async () => {
    const { result, asked, waits } = await player({ [T610]: [bad] }).run();
    expect(asked).toHaveLength(5);
    expect(waits).toEqual([3_000, 3_000, 3_000, 3_000]);
    const err = thrownBy(() => cpcAnswersOrThrow(result));
    expect(err.message).toBe(
      'CPC outlook 6-10 temperature: no good answer in 5 asks (5 unusable; last body: error 400 "Failed to execute query.")'
    );
    expect(isCpcOutlookTransportFailure(err)).toBe(false);
  });

  it('names every layer that never answered', async () => {
    const { result } = await player({ [T610]: [bad], [T814]: [bad] }).run();
    const { message } = thrownBy(() => cpcAnswersOrThrow(result));
    expect(message).toContain('CPC outlook 6-10 temperature: no good answer');
    expect(message).toContain('CPC outlook 8-14 temperature: no good answer');
  });

  it('a 404 beside a 503 throws the 404 after one ask', async () => {
    const play = player({ [T610]: [s503], [P610]: [s404] });
    await expect(play.run()).rejects.toThrow(/^CPC outlook returned status 404$/);
    expect(play.asked).toHaveLength(1);
  });

  it('a 503 alone is unverified after one ask, and the other layers keep their answers', async () => {
    const { result, asked } = await player({ [T610]: [s503] }).run();
    expect(asked).toHaveLength(1);
    expect([...result.good.keys()]).toEqual(KEYS.slice(1));
    expect(isCpcOutlookTransportFailure(thrownBy(() => cpcAnswersOrThrow(result)))).toBe(true);
  });

  it('bad, then 503, then good is good', async () => {
    const { result, asked } = await player({ [T610]: [bad, s503, good('late')] }).run();
    expect(asked).toHaveLength(3);
    expect(result.transport.size).toBe(0);
    expect(cpcAnswersOrThrow(result)[0]).toBe('late');
    expect(cpcNoteLines(result)).toEqual([
      'Live CPC outlook NOTE 6-10 temperature: 1 unusable answers before a good one'
    ]);
  });

  it('bad, then 503 four times is red, not unverified', async () => {
    const { result, asked } = await player({ [T610]: [bad, s503] }).run();
    expect(asked).toHaveLength(5);
    expect(result.transport.size).toBe(0);
    const err = thrownBy(() => cpcAnswersOrThrow(result));
    expect(err.message).toContain('no good answer in 5 asks (1 unusable;');
    expect(isCpcOutlookTransportFailure(err)).toBe(false);
  });

  it('a layer that never answered beside a 503 is red', async () => {
    const { result } = await player({ [T610]: [s503], [P610]: [bad] }).run();
    expect([...result.transport.keys()]).toEqual([T610]);
    expect(thrownBy(() => cpcAnswersOrThrow(result)).message).toContain('6-10 precipitation: no good answer');
  });

  it('a layer on a 503 is good when an ask for another layer brings its answer', async () => {
    const { result } = await player({ [T610]: [s503, good('late')], [P610]: [bad, good('late too')] }).run();
    expect(cpcAnswersOrThrow(result).slice(0, 2)).toEqual(['late', 'late too']);
  });

  it('keeps a good answer when a later ask of the same layer fails', async () => {
    const { result } = await player({ [T610]: [good('first'), s404], [P610]: [bad, good('late')] }).run();
    expect(cpcAnswersOrThrow(result).slice(0, 2)).toEqual(['first', 'late']);
  });

  it('a feature with no usable value is red after one ask', async () => {
    const play = player({ [T610]: [failed('Unusable CPC outlook response')] });
    await expect(play.run()).rejects.toThrow(/^Unusable CPC outlook response$/);
    expect(play.asked).toHaveLength(1);
  });

  it('a wrong layer order goes straight through', async () => {
    let asks = 0;
    const run = askCpcLayers<CpcOutlookLayer>({
      ask: () => {
        asks += 1;
        return Promise.resolve(
          cpcServiceAnswers([{ window: '8-14', variable: 'temperature', layer: { kind: 'empty' } }])
        );
      },
      wait: () => Promise.resolve(),
      isTransport: isCpcOutlookTransportFailure,
      lastBody: () => undefined
    });
    await expect(run).rejects.toThrow('CPC outlook layer order changed: 8-14 temperature');
    expect(asks).toBe(1);
  });

  it('an ask that leaves out an open layer is an error', async () => {
    const run = askCpcLayers<string>({
      ask: () => Promise.resolve(new Map()),
      wait: () => Promise.resolve(),
      isTransport: isCpcOutlookTransportFailure,
      lastBody: () => undefined
    });
    await expect(run).rejects.toThrow('gave no answer for this layer');
  });
});

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/cpc-outlook/${name}.json`, import.meta.url), 'utf8'));

const GOOD_BODY_BY_PATH: Array<[string, unknown]> = [
  ['/cpc_6_10_day_outlk/MapServer/0/query', fixture('6-10-temperature-39N95W')],
  ['/cpc_6_10_day_outlk/MapServer/1/query', fixture('6-10-precipitation-39N95W')],
  ['/cpc_8_14_day_outlk/MapServer/0/query', fixture('8-14-temperature-39N95W')],
  ['/cpc_8_14_day_outlk/MapServer/1/query', fixture('8-14-precipitation-39N95W')]
];

describe('with the real service', () => {
  /** The first layer gives the error body for `badAnswers` requests, then its good body. */
  function realService(badAnswers: number) {
    const service = new CpcOutlookService();
    const client = (service as unknown as { client: AxiosInstance }).client;
    let requests = 0;
    let firstLayer = 0;
    const adapter: AxiosAdapter = (config) => {
      requests += 1;
      const index = GOOD_BODY_BY_PATH.findIndex(([path]) => config.url?.endsWith(path));
      if (index === -1) throw new Error('unexpected path');
      if (index === 0) firstLayer += 1;
      const data = index === 0 && firstLayer <= badAnswers ? fixture('live-error') : GOOD_BODY_BY_PATH[index][1];
      return Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config });
    };
    client.defaults.adapter = adapter;
    const lastBody = recordCpcBodies(client);
    const seen: Array<string | undefined> = [];
    const run = () =>
      askCpcLayers<CpcOutlookLayer>({
        ask: async () => {
          const answers = cpcServiceAnswers(await service.getOutlook(39, -95));
          seen.push(lastBody(T610));
          return answers;
        },
        wait: () => Promise.resolve(),
        isTransport: isCpcOutlookTransportFailure,
        lastBody
      });
    return { run, seen, requests: () => requests };
  }

  it('one bad layer, then all good: 8 requests, and the 400 was recorded', async () => {
    const { run, seen, requests } = realService(1);
    const result = await run();
    expect(requests()).toBe(8);
    expect(seen).toEqual([BAD_BODY, 'no error object in the body']);
    expect(cpcAnswersOrThrow(result)).toHaveLength(4);
    expect(cpcNoteLines(result)).toHaveLength(1);
  });

  it('five bad asks: 20 requests, and the message holds the body', async () => {
    const { run, requests } = realService(5);
    const result = await run();
    expect(requests()).toBe(20);
    expect(thrownBy(() => cpcAnswersOrThrow(result)).message).toBe(
      'CPC outlook 6-10 temperature: no good answer in 5 asks (5 unusable; last body: error 400 "Failed to execute query.")'
    );
  });
});

describe('recordCpcBodies', () => {
  const PATH = '/vector/rest/services/outlooks/cpc_8_14_day_outlk/MapServer/1/query';
  function recorded(data: unknown) {
    const client = axios.create({
      adapter: (config) => Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config })
    });
    return { client, lastBody: recordCpcBodies(client) };
  }

  it('reads the layer from a full URL, and returns the body unchanged', async () => {
    const body = { error: { code: 400, message: 'x'.repeat(300) } };
    const { client, lastBody } = recorded(body);
    expect((await client.get(`https://example.com${PATH}`)).data).toBe(body);
    expect(lastBody('8-14 precipitation')).toBe(`error 400 "${'x'.repeat(200)}"`);
    expect(lastBody('6-10 temperature')).toBeUndefined();
  });

  it.each([['text'], [null], [{ features: [] }], [{ error: 'text' }]])('says so for a body with no error object: %j', async (data) => {
    const { client, lastBody } = recorded(data);
    await client.get(PATH);
    expect(lastBody('8-14 precipitation')).toBe('no error object in the body');
  });

  it('throws on a path that names no layer', async () => {
    const { client } = recorded({});
    await expect(client.get('/outlooks/other/MapServer/0/query')).rejects.toThrow('names no known layer');
  });

  it('keeps the last body when a later request gets no HTTP 200', async () => {
    const { client, lastBody } = recorded(fixture('live-error'));
    await client.get(PATH);
    client.defaults.adapter = (config) => Promise.reject(new AxiosError('no answer', 'ECONNRESET', config));
    await expect(client.get(PATH)).rejects.toThrow('no answer');
    expect(lastBody('8-14 precipitation')).toBe(BAD_BODY);
  });
});
