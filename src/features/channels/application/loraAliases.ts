import type { LoraEntry } from './loraCatalog';
import { suggestAlias } from './loraNaming';

export type AliasChange = Pick<LoraEntry, 'id' | 'file' | 'updatedAt' | 'alias'> & {
  next: string;
  source: 'ai' | 'rule';
};

export function isManualAlias(entry: LoraEntry) {
  if (!entry.alias) return false;
  if (entry.aliasSource) return entry.aliasSource === 'manual';
  return entry.alias !== suggestAlias(entry.file, entry.baseModel) && entry.alias !== suggestAlias(entry.file);
}

export async function proposeAliases(entries: readonly LoraEntry[], _model: string, _language: string, signal: AbortSignal) {
  const changes: AliasChange[] = [];
  for (let offset = 0; offset < entries.length; offset += 32) {
    signal.throwIfAborted();
    const batch = entries.slice(offset, offset + 32);
    batch.forEach(({ id, file, alias, updatedAt, baseModel }) => {
      const next = suggestAlias(file, baseModel);
      if (next && next !== alias) changes.push({ id, file, updatedAt, alias, next, source: 'rule' });
    });
  }
  return changes;
}
