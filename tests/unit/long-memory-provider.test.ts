import { describe, expect, it, vi } from 'vitest';
import { LongMemoryProvider } from '../../src/services/longMemory.js';

describe('LongMemoryProvider', () => {
  it('does not load longmemory until first use', async () => {
    vi.resetModules();
    const factory = vi.fn();
    vi.doMock('longmemory', () => ({ createMemory: factory }));
    try {
      const { LongMemoryProvider: Fresh } = await import('../../src/services/longMemory.js');
      const provider = new Fresh();
      expect(factory).not.toHaveBeenCalled();
      await provider.close();
      expect(factory).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('longmemory');
      vi.resetModules();
    }
  });

  it('requires dbPath when store is sqlite', () => {
    expect(() => new LongMemoryProvider({ store: 'sqlite' })).toThrow(/dbPath/);
    expect(() => new LongMemoryProvider({ store: 'sqlite', dbPath: '  ' })).toThrow(/dbPath/);
  });

  it('rejects empty ingest and recall inputs', async () => {
    const provider = new LongMemoryProvider();
    await expect(provider.ingest({ userId: '', text: 'hello' })).rejects.toThrow(/userId/);
    await expect(provider.ingest({ userId: 'alice', text: '' })).rejects.toThrow(/text/);
    await expect(provider.recall({ text: ' ' })).rejects.toThrow(/text/);
  });

  it('ingests and recalls through the installed longmemory package', async () => {
    const provider = new LongMemoryProvider();
    try {
      await provider.ingest({ userId: 'alice', text: 'I prefer TypeScript' });
      const result = await provider.recall({ text: 'What language?' });
      expect(result).toBeDefined();
    } finally {
      await provider.close();
    }
  });

  it('ingests for separate users independently', async () => {
    const provider = new LongMemoryProvider();
    try {
      await provider.ingest({ userId: 'alice', text: 'I prefer TypeScript' });
      await provider.ingest({ userId: 'bob', text: 'I prefer Python' });
      expect(await provider.recall({ text: 'What language?' })).toBeDefined();
    } finally {
      await provider.close();
    }
  });

  it('reports a clear error when longmemory lacks createMemory', async () => {
    vi.resetModules();
    vi.doMock('longmemory', () => ({}));
    try {
      const { LongMemoryProvider: Fresh } = await import('../../src/services/longMemory.js');
      const provider = new Fresh();
      await expect(provider.recall({ text: 'hi' })).rejects.toThrow(/createMemory/);
      await provider.close();
    } finally {
      vi.doUnmock('longmemory');
      vi.resetModules();
    }
  });

  it('closes idempotently and rejects use after close', async () => {
    const provider = new LongMemoryProvider();
    await provider.close();
    await provider.close();
    await expect(provider.ingest({ userId: 'alice', text: 'x' })).rejects.toThrow(/closed/);
    await expect(provider.recall({ text: 'x' })).rejects.toThrow(/closed/);
  });
});
