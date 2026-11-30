import { useLoraLibraryStore } from '../store/loraLibraryStore';

/** ComfyUI reports installed LoRAs as a JSON array of filenames. Anything else yields no entries. */
export function parseLoraNames(body: unknown): string[] {
  if (!Array.isArray(body)) return [];
  return body.filter((name): name is string => typeof name === 'string' && name.trim().length > 0).map((name) => name.trim());
}

/**
 * Refresh one provider's library from whatever transport the caller owns.
 * Kept free of HTTP details so the settings page and tests can reuse it.
 */
export async function syncProviderLoras(providerId: string, load: () => Promise<unknown>): Promise<number> {
  const names = parseLoraNames(await load());
  useLoraLibraryStore.getState().sync(providerId, names);
  return names.length;
}
