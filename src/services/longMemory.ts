/**
 * Opt-in LongMemory provider.
 *
 * `longmemory` is an optional dependency, so it is loaded lazily via a dynamic
 * import only after a caller constructs this provider and performs a read or
 * write. Default weather paths never import this module or touch the package.
 */

export interface LongMemoryProviderOptions {
  /** `sqlite` selects persistent storage; omit to use the in-memory store. */
  store?: 'sqlite';
  /** Database path; required when `store` is `sqlite`. */
  dbPath?: string;
  /** Tenant boundary passed to `createMemory`. */
  tenantId?: string;
  /** User boundary passed to `createMemory`. */
  userId?: string;
}

export interface LongMemoryIngestInput {
  userId: string;
  text: string;
}

export interface LongMemoryRecallInput {
  text: string;
}

interface LongMemoryInstance {
  ingest(entry: { user_id: string; text: string }): Promise<unknown>;
  recall(query: { text: string; mode: 'strict' }): Promise<unknown>;
  close(): Promise<unknown>;
}

type CreateMemory = (options?: Record<string, unknown>) => Promise<LongMemoryInstance>;

function createMemoryFactory(value: unknown): CreateMemory | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const candidate = (value as { createMemory?: unknown }).createMemory;
  return typeof candidate === 'function' ? (candidate as CreateMemory) : undefined;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export class LongMemoryProvider {
  readonly #options: LongMemoryProviderOptions;
  #instance: Promise<LongMemoryInstance> | undefined;
  #closed = false;

  constructor(options: LongMemoryProviderOptions = {}) {
    if (options.store === 'sqlite' && !nonEmpty(options.dbPath)) {
      throw new TypeError('dbPath is required when store is sqlite');
    }
    this.#options = { ...options };
  }

  async ingest(input: LongMemoryIngestInput): Promise<void> {
    this.#assertOpen();
    if (!nonEmpty(input?.userId)) {
      throw new TypeError('userId must be a non-empty string');
    }
    if (!nonEmpty(input?.text)) {
      throw new TypeError('text must be a non-empty string');
    }
    const memory = await this.#getMemory();
    await memory.ingest({ user_id: input.userId, text: input.text });
  }

  /** Returns the raw result from `longmemory`'s strict recall. */
  async recall(input: LongMemoryRecallInput): Promise<unknown> {
    this.#assertOpen();
    if (!nonEmpty(input?.text)) {
      throw new TypeError('text must be a non-empty string');
    }
    const memory = await this.#getMemory();
    return memory.recall({ text: input.text, mode: 'strict' });
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    const pending = this.#instance;
    this.#instance = undefined;
    if (!pending) {
      return;
    }
    const memory = await pending.catch(() => undefined);
    if (memory) {
      await memory.close();
    }
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new Error('LongMemory provider is closed');
    }
  }

  #getMemory(): Promise<LongMemoryInstance> {
    this.#instance ??= this.#load();
    return this.#instance;
  }

  async #load(): Promise<LongMemoryInstance> {
    let loaded: unknown;
    try {
      loaded = await import('longmemory');
    } catch (cause) {
      this.#instance = undefined;
      throw new Error(
        'Optional dependency "longmemory" is not installed. Install it with `npm install longmemory` to enable the LongMemory provider.',
        { cause },
      );
    }
    const createMemory = createMemoryFactory(loaded);
    if (!createMemory) {
      this.#instance = undefined;
      throw new Error('Installed "longmemory" package does not export createMemory().');
    }
    const options: Record<string, unknown> = {};
    if (this.#options.store) options.store = this.#options.store;
    if (this.#options.dbPath) options.db_path = this.#options.dbPath;
    if (this.#options.tenantId) options.tenant_id = this.#options.tenantId;
    if (this.#options.userId) options.user_id = this.#options.userId;
    return createMemory(Object.keys(options).length > 0 ? options : undefined);
  }
}
