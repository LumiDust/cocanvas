import { describe, expect, it } from 'vitest';
import { filterLorasByTag, loraIdFromFile, loraLabel, resolveLoraForCapability, setLoraMetadata, syncLoraLibrary } from './loraCatalog';

describe('loraIdFromFile', () => {
  it('derives a stable slug from the filename', () => {
    expect(loraIdFromFile('qwen-image-2.1-qma-camera-angles.safetensors')).toBe('qwen-image-2-1-qma-camera-angles');
  });
});

describe('syncLoraLibrary', () => {
  it('keeps stored alias and tags while adopting new files', () => {
    const previous = [{ id: 'qwen-image-2-1-qma-camera-angles', file: 'qwen-image-2.1-qma-camera-angles.safetensors', alias: '多机位', tags: ['camera-angle'], updatedAt: 1 }];
    const result = syncLoraLibrary(['qwen-image-2.1-qma-camera-angles.safetensors', 'denia.safetensors'], previous, 5);
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]).toMatchObject({ alias: '多机位', tags: ['camera-angle'] });
    expect(result.added).toEqual(['denia']);
    expect(result.missing).toEqual([]);
  });

  it('reports files that disappeared from the server', () => {
    const previous = [{ id: 'gone', file: 'gone.safetensors', tags: [], updatedAt: 1 }];
    const result = syncLoraLibrary([], previous);
    expect(result.entries).toHaveLength(0);
    expect(result.missing).toEqual(['gone']);
  });
});

describe('labels and capabilities', () => {
  it('prefers the alias, otherwise humanises the filename', () => {
    expect(loraLabel({ file: 'x.safetensors', alias: '光影' })).toBe('光影');
    expect(loraLabel({ file: 'qwen-image-2.1-qma-camera-angles.safetensors' })).toBe('qwen image 2.1 qma camera angles');
  });

  it('resolves a capability only when exactly one LoRA claims it', () => {
    const entries = [
      { id: 'a', file: 'a.safetensors', tags: ['camera-angle'], updatedAt: 1 },
      { id: 'b', file: 'b.safetensors', tags: ['style'], updatedAt: 1 },
    ];
    expect(resolveLoraForCapability(entries, 'camera-angle')?.id).toBe('a');
    expect(resolveLoraForCapability(entries, 'unknown')).toBeUndefined();
    expect(resolveLoraForCapability([...entries, { id: 'c', file: 'c.safetensors', tags: ['style'], updatedAt: 1 }], 'style')).toBeUndefined();
  });

  it('filters tags case-insensitively', () => {
    const entries = [{ id: 'a', file: 'a.safetensors', tags: ['Camera-Angle'], updatedAt: 1 }];
    expect(filterLorasByTag(entries, 'camera-angle')).toHaveLength(1);
  });
});

describe('setLoraMetadata', () => {
  it('trims aliases, dedupes tags and clears an empty alias', () => {
    const entries = [{ id: 'a', file: 'a.safetensors', alias: '旧', tags: ['style'], updatedAt: 1 }];
    const next = setLoraMetadata(entries, 'a', { alias: '  ', tags: ['style', ' style ', 'lighting'] }, 9);
    expect(next[0]).toMatchObject({ alias: undefined, tags: ['style', 'lighting'], updatedAt: 9 });
  });
});
