import { describe, expect, it } from 'vitest';
import { isManualAlias, proposeAliases } from './loraAliases';
import { useLoraLibraryStore } from '../store/loraLibraryStore';
import { suggestAlias } from './loraNaming';

const entry = { id: 'motion', file: 'private/motion.safetensors', tags: ['motion'], updatedAt: 1,
  baseModel: 'minimax_h3', triggerWords: ['private trigger'], note: 'private notes' };
const signal = new AbortController().signal;

describe('LoRA aliases', () => {
  it('protects manual names and recognizes old automatic ones', () => {
    expect(isManualAlias({ ...entry, alias: 'custom' })).toBe(true);
    expect(isManualAlias({ ...entry, alias: suggestAlias(entry.file, entry.baseModel) })).toBe(false);
    expect(isManualAlias({ ...entry, alias: 'custom', aliasSource: 'ai' })).toBe(false);
  });

  it('previews locally and applies once without losing metadata', async () => {
    const state = useLoraLibraryStore.getState();
    useLoraLibraryStore.setState({ libraries: { server: { entries: [entry], missing: [], syncedAt: 1 } } });
    const changes = await proposeAliases([entry], '', 'zh', signal);
    expect(useLoraLibraryStore.getState().libraries.server.entries[0]).toEqual(entry);
    expect(state.applyAliases('server', changes)).toBe(1);
    const saved = useLoraLibraryStore.getState().libraries.server.entries[0];
    expect(saved).toMatchObject({ tags: ['motion'], alias: changes[0].next, note: entry.note,
      triggerWords: entry.triggerWords, file: entry.file });
    expect(state.applyAliases('server', changes)).toBe(0);
  });

  it('skips manual changes made during preview', async () => {
    const state = useLoraLibraryStore.getState();
    useLoraLibraryStore.setState({ libraries: { server: { entries: [entry], missing: [], syncedAt: 1 } } });
    const changes = await proposeAliases([entry], '', 'zh', signal);
    state.annotate('server', entry.id, { alias: 'keep', aliasSource: 'manual' });
    expect(state.applyAliases('server', changes)).toBe(0);
    expect(useLoraLibraryStore.getState().libraries.server.entries[0].alias).toBe('keep');
  });
});
