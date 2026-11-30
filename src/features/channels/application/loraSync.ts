import { useLoraLibraryStore } from '../store/loraLibraryStore';
import { suggestAlias, suggestTags } from './loraNaming';
import { parseLoraMetadata } from './loraMetadata';

/** ComfyUI reports installed LoRAs as a JSON array of filenames. Anything else yields no entries. */
/** LoRAs live on the server, not on one channel: key the library by origin so channels share it. */
export function loraLibraryKey(baseUrl: string): string {
  try { return new URL(baseUrl).origin; } catch { return baseUrl; }
}

export function parseLoraNames(body: unknown): string[] {
  if (!Array.isArray(body)) return [];
  return body.filter((name): name is string => typeof name === 'string' && name.trim().length > 0).map((name) => name.trim());
}

/**
 * Refresh one provider's library from whatever transport the caller owns.
 * Kept free of HTTP details so the settings page and tests can reuse it.
 */
export async function syncProviderLoras(providerId: string, load: () => Promise<unknown>, loadMeta?: (file: string) => Promise<unknown>): Promise<number> {
  const names = parseLoraNames(await load());
  useLoraLibraryStore.getState().sync(providerId, names);
  // First sight of a file gets a readable alias and capability tags; later edits always win.
  for (const entry of useLoraLibraryStore.getState().libraries[providerId]?.entries ?? []) {
    if (entry.alias || entry.tags.length) continue;
    useLoraLibraryStore.getState().annotate(providerId, entry.id, { alias: suggestAlias(entry.file), tags: suggestTags(entry.file) });
  }
  if (loadMeta) {
    const entries = useLoraLibraryStore.getState().libraries[providerId]?.entries ?? [];
    await Promise.all(entries.map(async (entry) => {
      try {
        const facts = parseLoraMetadata(await loadMeta(entry.file));
        if (!facts.baseModel && !facts.triggerWords.length) return;
        useLoraLibraryStore.getState().annotate(providerId, entry.id, { baseModel: facts.baseModel, triggerWords: facts.triggerWords });
      } catch { /* metadata is optional; a missing endpoint must not break the sync */ }
    }));
  }
  return names.length;
}
