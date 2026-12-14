/**
 * LoRA catalog: what the server has, what we call it, and what it can do.
 * Files come from ComfyUI; alias, tags and notes are ours and must survive a resync.
 */
export interface LoraEntry {
  id: string;
  file: string;
  alias?: string;
  aliasSource?: 'manual' | 'ai' | 'rule';
  tags: string[];
  baseModel?: string;
  triggerWords?: string[];
  note?: string;
  updatedAt: number;
}

/** One chosen LoRA for a slot: the file name as ComfyUI knows it, plus an optional strength. */
export interface LoraSlotSelection {
  name: string;
  strength?: number;
}

export interface LoraSyncResult {
  entries: LoraEntry[];
  added: string[];
  missing: string[];
}

export function loraIdFromFile(file: string): string {
  return file.trim().toLowerCase().replace(/\.[^.]+$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function loraLabel(entry: Pick<LoraEntry, 'file' | 'alias'>): string {
  const alias = entry.alias?.trim();
  if (alias) return alias;
  const stem = entry.file.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  return stem || entry.file;
}

/** Merge the server listing with stored metadata. Stored alias/tags/note always win. */
export function syncLoraLibrary(installed: readonly string[], previous: readonly LoraEntry[], now = Date.now()): LoraSyncResult {
  const known = new Map(previous.map((entry) => [entry.id, entry]));
  const entries: LoraEntry[] = [];
  const added: string[] = [];
  for (const file of installed) {
    const id = loraIdFromFile(file);
    if (!id) continue;
    const existing = known.get(id);
    if (existing) {
      entries.push({ ...existing, file });
      known.delete(id);
      continue;
    }
    entries.push({ id, file, tags: [], updatedAt: now });
    added.push(id);
  }
  return { entries, added, missing: [...known.keys()] };
}

export function filterLorasByTag(entries: readonly LoraEntry[], tag: string): LoraEntry[] {
  const needle = tag.trim().toLowerCase();
  if (!needle) return [...entries];
  return entries.filter((entry) => entry.tags.some((value) => value.trim().toLowerCase() === needle));
}

/**
 * Resolve the LoRA a capability needs, e.g. the camera-angle slot of an edit workflow.
 * Ambiguity stays unresolved instead of silently picking an arbitrary file.
 */
export function resolveLoraForCapability(entries: readonly LoraEntry[], capability: string): LoraEntry | undefined {
  const matches = filterLorasByTag(entries, capability);
  return matches.length === 1 ? matches[0] : undefined;
}

export function setLoraMetadata(entries: readonly LoraEntry[], id: string, patch: { aliasSource?: 'manual' | 'rule'; alias?: string; tags?: string[]; note?: string; baseModel?: string; triggerWords?: string[] }, now = Date.now()): LoraEntry[] {
  return entries.map((entry) => {
    if (entry.id !== id) return entry;
    const tags = patch.tags ? [...new Set(patch.tags.map((tag) => tag.trim()).filter(Boolean))] : entry.tags;
    const alias = patch.alias !== undefined ? patch.alias.trim() || undefined : entry.alias;
    const note = patch.note !== undefined ? patch.note : entry.note;
    return { ...entry, alias, tags, note,
      ...(patch.alias !== undefined ? { aliasSource: patch.aliasSource ?? 'rule' as const } : {}),
      ...(patch.baseModel !== undefined ? { baseModel: patch.baseModel || undefined } : {}),
      ...(patch.triggerWords !== undefined ? { triggerWords: patch.triggerWords } : {}), updatedAt: now };
  });
}
