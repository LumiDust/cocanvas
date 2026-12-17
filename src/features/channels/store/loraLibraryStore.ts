import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { channelPersistenceStorage } from './channelPersistence';
import { setLoraMetadata, syncLoraLibrary, type LoraEntry } from '../application/loraCatalog';
import type { AliasChange } from '../application/loraAliases';

export interface LoraLibrary {
  entries: LoraEntry[];
  syncedAt: number;
  /** Files the server no longer reports; kept so aliases and tags are not lost. */
  missing: string[];
}

interface LoraLibraryState {
  libraries: Record<string, LoraLibrary>;
  sync(providerId: string, installed: readonly string[], now?: number): void;
  applyAliases(providerId: string, changes: AliasChange[]): number;
  annotate(providerId: string, id: string, patch: { aliasSource?: 'manual' | 'rule'; alias?: string; tags?: string[]; note?: string; baseModel?: string; triggerWords?: string[] }): void;
  clear(providerId: string): void;
}

export const useLoraLibraryStore = create<LoraLibraryState>()(
  persist(
    (set) => ({
      libraries: {},
      sync: (providerId, installed, now = Date.now()) => set((state) => {
        const previous = state.libraries[providerId];
        const result = syncLoraLibrary(installed, previous?.entries ?? [], now);
        return { libraries: { ...state.libraries, [providerId]: { entries: result.entries, syncedAt: now, missing: result.missing } } };
      }),
      annotate: (providerId, id, patch) => set((state) => {
        const library = state.libraries[providerId];
        if (!library) return state;
        return { libraries: { ...state.libraries, [providerId]: { ...library, entries: setLoraMetadata(library.entries, id, patch) } } };
      }),
      applyAliases: (providerId, changes) => {
        const byId = new Map(changes.map(change => [change.id, change]));
        let count = 0;
        set(state => {
          const library = state.libraries[providerId];
          if (!library) return state;
          const entries = library.entries.map(entry => {
            const change = byId.get(entry.id);
            if (!change || change.file !== entry.file || change.alias !== entry.alias || entry.updatedAt !== change.updatedAt) return entry;
            count++;
            return { ...entry, alias: change.next, aliasSource: change.source, updatedAt: Date.now() };
          });
          return count ? { libraries: { ...state.libraries, [providerId]: { ...library, entries } } } : state;
        });
        return count;
      },
      clear: (providerId) => set((state) => {
        const next = { ...state.libraries };
        delete next[providerId];
        return { libraries: next };
      }),
    }),
    { name: 'lora-library-storage', storage: createJSONStorage(() => channelPersistenceStorage) },
  ),
);
