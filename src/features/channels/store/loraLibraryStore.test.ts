import { beforeEach, describe, expect, it } from 'vitest';
import { useLoraLibraryStore } from './loraLibraryStore';

beforeEach(() => { useLoraLibraryStore.setState({ libraries: {} }); });

describe('lora library store', () => {
  it('keeps aliases across a resync that drops a file', () => {
    const store = useLoraLibraryStore.getState();
    store.sync('comfy', ['a.safetensors', 'b.safetensors'], 1);
    store.annotate('comfy', 'a', { alias: '机位', tags: ['camera-angle'] });
    useLoraLibraryStore.getState().sync('comfy', ['a.safetensors'], 2);
    const library = useLoraLibraryStore.getState().libraries.comfy;
    expect(library.entries).toHaveLength(1);
    expect(library.entries[0]).toMatchObject({ alias: '机位', tags: ['camera-angle'] });
    expect(library.missing).toEqual(['b']);
    expect(library.syncedAt).toBe(2);
  });

  it('ignores annotations for an unknown provider or entry', () => {
    useLoraLibraryStore.getState().annotate('missing', 'a', { alias: 'x' });
    useLoraLibraryStore.getState().sync('comfy', ['a.safetensors'], 1);
    useLoraLibraryStore.getState().annotate('comfy', 'unknown', { alias: 'x' });
    const library = useLoraLibraryStore.getState().libraries.comfy;
    expect(library.entries[0].alias).toBeUndefined();
  });
});
