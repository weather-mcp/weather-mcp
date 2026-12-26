import { createServer } from 'node:net';

/**
 * The range that the ports come from. It lies below the ports that Linux (32768), macOS and Windows (49152) hand
 * out by themselves, so no `listen(0)` and no outgoing connection of another test takes one between the release
 * here and its use by a child process. A port from `listen(0)` can go to the next one who asks.
 */
const FIRST_PORT = 20_000;
const PORT_COUNT = 10_000;
const MAX_TRIES = 50;

/** True when nothing holds the port on 127.0.0.1: the bind itself is the proof, not a missing log line. */
export async function portIsFree(port: number): Promise<boolean> {
  const srv = createServer();
  const bound = await new Promise<boolean>((resolve) => {
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => resolve(true));
  });
  if (bound) await new Promise<void>((resolve) => srv.close(() => resolve()));
  return bound;
}

/** A port for a child process to bind: free a moment ago, and in a range where nobody is given one by chance. */
export async function freePort(): Promise<number> {
  for (let i = 0; i < MAX_TRIES; i++) {
    const port = FIRST_PORT + Math.floor(Math.random() * PORT_COUNT);
    if (await portIsFree(port)) return port;
  }
  throw new Error(`No free port in ${MAX_TRIES} tries from ${FIRST_PORT}`);
}
