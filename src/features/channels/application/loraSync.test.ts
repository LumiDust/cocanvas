import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseLoraNames, syncProviderLoras } from './loraSync';
import { useLoraLibraryStore } from '../store/loraLibraryStore';

beforeEach(() => { useLoraLibraryStore.setState({ libraries: {} }); });

describe('parseLoraNames', () => {
  it('keeps only usable filenames', () => {
    expect(parseLoraNames(['a.safetensors', '  b.safetensors ', 3, null, ''])).toEqual(['a.safetensors', 'b.safetensors']);
    expect(parseLoraNames({ not: 'an array' })).toEqual([]);
  });
});

describe('syncProviderLoras', () => {
  it('writes the fetched listing into the provider library', async () => {
    const load = vi.fn().mockResolvedValue(['qwen-image-2.1-qma-camera-angles.safetensors']);
    expect(await syncProviderLoras('comfy', load)).toBe(1);
    const library = useLoraLibraryStore.getState().libraries.comfy;
    expect(library.entries.map((entry) => entry.file)).toEqual(['qwen-image-2.1-qma-camera-angles.safetensors']);
  });
});
