export interface LoraMetadata {
  baseModel?: string;
  networkModule?: string;
  triggerWords: string[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** ComfyUI returns { "<file>": { metadata: {...} } }; some builds return the metadata object directly. */
function metadataOf(body: unknown): Record<string, unknown> | undefined {
  const root = asRecord(body);
  if (!root) return undefined;
  const first = Object.values(root)[0];
  const nested = asRecord(asRecord(first)?.metadata);
  return nested ?? asRecord(root.metadata) ?? root;
}

function topTags(tagFrequency: unknown, limit = 6): string[] {
  const raw = typeof tagFrequency === 'string' ? tagFrequency : undefined;
  if (!raw) return [];
  try {
    const parsed = asRecord(JSON.parse(raw));
    if (!parsed) return [];
    const counted: { tag: string; count: number }[] = [];
    for (const bucket of Object.values(parsed)) {
      const tags = asRecord(bucket);
      if (!tags) continue;
      for (const [tag, count] of Object.entries(tags)) {
        if (typeof count === 'number') counted.push({ tag: tag.split(',').pop()?.trim() || tag, count });
      }
    }
    counted.sort((left, right) => right.count - left.count);
    return [...new Set(counted.map((item) => item.tag))].filter(Boolean).slice(0, limit);
  } catch { return []; }
}

export function parseLoraMetadata(body: unknown): LoraMetadata {
  const meta = metadataOf(body);
  if (!meta) return { triggerWords: [] };
  const baseModel = typeof meta.ss_base_model_version === 'string' ? meta.ss_base_model_version : undefined;
  const networkModule = typeof meta.ss_network_module === 'string' ? meta.ss_network_module : undefined;
  return { baseModel, networkModule, triggerWords: topTags(meta.ss_tag_frequency) };
}
