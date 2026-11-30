import type { LoraSlotSelection } from './loraCatalog';

export interface LoraSlot {
  nodeId: string;
  nameInput: string;
  strengthInput?: string;
  capability?: string;
}

export interface LoraPatch {
  nodeId: string;
  nameInput: string;
  name: string;
  strengthInput?: string;
  strength?: number;
}

export interface LoraPlan {
  patches: LoraPatch[];
  /** Slots whose capability nothing selected; the graph keeps its saved value. */
  unresolved: string[];
}

export const DEFAULT_LORA_STRENGTH_RANGE = { min: 0, max: 2 } as const;

export function clampLoraStrength(value: number, range: { min: number; max: number } = DEFAULT_LORA_STRENGTH_RANGE): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(range.max, Math.max(range.min, value));
}

/**
 * Turn per-capability selections into input patches. A slot without a selection is left
 * untouched so the workflow keeps the LoRA it was saved with.
 */
export function planLoraPatches(
  slots: readonly LoraSlot[],
  selections: Readonly<Record<string, LoraSlotSelection>>,
  range: { min: number; max: number } = DEFAULT_LORA_STRENGTH_RANGE,
): LoraPlan {
  const patches: LoraPatch[] = [];
  const unresolved: string[] = [];
  for (const slot of slots) {
    const key = slot.capability ?? slot.nodeId;
    const selection = selections[key];
    if (!selection || !selection.name.trim()) {
      unresolved.push(key);
      continue;
    }
    const patch: LoraPatch = { nodeId: slot.nodeId, nameInput: slot.nameInput, name: selection.name.trim() };
    if (slot.strengthInput && selection.strength !== undefined) {
      patch.strengthInput = slot.strengthInput;
      patch.strength = clampLoraStrength(selection.strength, range);
    }
    patches.push(patch);
  }
  return { patches, unresolved };
}

/** Apply patches to a cloned workflow; unknown nodes are reported rather than silently skipped. */
export function applyLoraPatches(
  workflow: Record<string, Record<string, unknown>>,
  patches: readonly LoraPatch[],
): { workflow: Record<string, Record<string, unknown>>; missingNodes: string[] } {
  const next = structuredClone(workflow);
  const missingNodes: string[] = [];
  for (const patch of patches) {
    const node = next[patch.nodeId];
    if (!node) { missingNodes.push(patch.nodeId); continue; }
    const inputs = (node.inputs ?? {}) as Record<string, unknown>;
    inputs[patch.nameInput] = patch.name;
    if (patch.strengthInput && patch.strength !== undefined) inputs[patch.strengthInput] = patch.strength;
    node.inputs = inputs;
  }
  return { workflow: next, missingNodes };
}
