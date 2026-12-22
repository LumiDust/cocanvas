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

/** One declared slot as a node UI sees it: the selection key, and the tag it filters the library by. */
export interface LoraSlotChoice {
  key: string;
  capability?: string;
  nodeId: string;
}

/**
 * Selection keys a workflow declares, in graph order. Slots that share a capability are one
 * choice, so the picker never shows the same tag twice.
 */
export function declaredLoraSlots(slots: readonly LoraSlot[]): LoraSlotChoice[] {
  const seen = new Set<string>();
  const choices: LoraSlotChoice[] = [];
  for (const slot of slots) {
    const key = slot.capability ?? slot.nodeId;
    if (seen.has(key)) continue;
    seen.add(key);
    choices.push({ key, ...(slot.capability ? { capability: slot.capability } : {}), nodeId: slot.nodeId });
  }
  return choices;
}

function recordOrUndefined(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function slotEntry(extra: Record<string, unknown> | null | undefined, key: string) {
  return recordOrUndefined(recordOrUndefined(extra?.loras)?.[key]);
}

export function isLoraDisabled(extra: Record<string, unknown> | null | undefined, key: string) {
  return slotEntry(extra, key)?.disabled === true;
}

/** Read one slot's choice out of `extra_params.loras`; malformed entries read as "nothing chosen". */
export function readLoraChoice(extraParams: Record<string, unknown> | undefined, key: string): LoraSlotSelection | undefined {
  const entry = slotEntry(extraParams, key);
  if (entry?.disabled === true) return undefined;
  return parseChoice(entry);
}

function parseChoice(entry: Record<string, unknown> | undefined): LoraSlotSelection | undefined {
  const name = entry?.name;
  if (typeof name !== 'string' || !name.trim()) return undefined;
  const strength = entry?.strength;
  return { name, ...(typeof strength === 'number' && Number.isFinite(strength) ? { strength } : {}) };
}

/**
 * Write one slot's choice, dropping the key (and the whole bag) when it is cleared, so an
 * untouched node never ships an empty `loras` object to the server.
 */
export function writeLoraChoice(
  extraParams: Record<string, unknown> | undefined,
  key: string,
  choice: LoraSlotSelection | { disabled: true } | undefined,
): Record<string, unknown> {
  const loras = { ...(recordOrUndefined(recordOrUndefined(extraParams)?.loras) ?? {}) };
  if (choice && 'disabled' in choice) {
    if (extraParams && isLoraDisabled(extraParams, key)) return extraParams;
    const previous = readLoraChoice(extraParams, key);
    loras[key] = previous ? { disabled: true, previous } : { disabled: true };
  } else if (choice && choice.name.trim()) {
    loras[key] = { name: choice.name, ...(choice.strength !== undefined ? { strength: choice.strength } : {}) };
  } else {
    delete loras[key];
  }
  const next = { ...(recordOrUndefined(extraParams) ?? {}) };
  if (Object.keys(loras).length) next.loras = loras;
  else delete next.loras;
  return next;
}

/** Re-enable the previous replacement, or inherit the saved workflow if there was none. */
export function restoreLoraChoice(extra: Record<string, unknown>, key: string) {
  if (!isLoraDisabled(extra, key)) return extra;
  return writeLoraChoice(extra, key, parseChoice(recordOrUndefined(slotEntry(extra, key)?.previous)));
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
