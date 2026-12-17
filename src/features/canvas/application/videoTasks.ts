import type { VideoTask } from '../domain/canvasNodes';
import type { VideoCatalogEntry, VideoModelConfigValue } from './videoModelCatalog';
import { resolveVideoModelConfig } from './videoModelCatalog';

/** Never let dedicated operations fall back to an ordinary generation model, including
 * after a provider disappears or an old workflow is edited in place. Ordinary nodes
 * with an explicit specialized model retain the previous workflow selection. */
export function videoTaskCatalog(catalog: VideoCatalogEntry[], task?: VideoTask, savedId?: string) {
  if (task === 'upscale') return catalog.filter(entry => entry.stockVideoUpscale);
  if (task === 'continuation') return catalog.filter(entry => entry.videoContinuation);
  if (task !== undefined) return [];
  return catalog.filter(entry => entry.id === savedId || !(entry.videoContinuation || entry.stockVideoUpscale));
}

export function resolveVideoTaskConfig(catalog: VideoCatalogEntry[], task?: VideoTask, current?: VideoModelConfigValue) {
  if (task && current && !catalog.some(entry => entry.usable && entry.id === current.entryId)) return;
  return resolveVideoModelConfig(catalog, current);
}
