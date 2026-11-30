import type { ComfyUIWorkflowDefinition } from './comfyWorkflows';

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined;
}

/** Names an auto-grow image input advertises, e.g. image_1 … image_15. */
function autogrowNames(definition: unknown): string[] {
  const required = asRecord(asRecord(asRecord(definition)?.input)?.required);
  const images = required?.images;
  if (!Array.isArray(images)) return [];
  const options = asRecord(images[1]);
  // COMFY_AUTOGROW_V3 advertises its slots inside `template`, not at the top level.
  const names = options?.names ?? asRecord(options?.template)?.names;
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : [];
}

/**
 * How many reference images a workflow can carry, taken from the encoder node's
 * own definition rather than from the number of LoadImage nodes that happen to exist.
 */
export function imageSlotCapacity(objectInfo: unknown, workflow: Record<string, Json>): number {
  const info = asRecord(objectInfo);
  if (!info) return 0;
  for (const node of Object.values(workflow)) {
    const classType = typeof node?.class_type === 'string' ? node.class_type : '';
    if (!classType) continue;
    const names = autogrowNames(info[classType]);
    if (names.length) return names.length;
  }
  return 0;
}

export interface ExpandedSlots {
  workflow: Record<string, Json>;
  bindings: { nodeId: string; input: string }[];
  added: number;
}

/**
 * Add LoadImage nodes until the workflow carries \`capacity\` reference slots.
 * Existing slots are kept in order; only the shortfall is appended.
 */
export function expandImageSlots(workflowInput: Record<string, Json>, bindingsInput: readonly { nodeId: string; input: string }[], capacity: number): ExpandedSlots {
  const workflow = structuredClone(workflowInput);
  const bindings = [...bindingsInput];
  const encoderId = Object.keys(workflow).find((id) => Object.values(workflow[id] as Json).includes('TextEncodeQwenImage21')) ?? null;
  let added = 0;
  let nextId = Math.max(0, ...Object.keys(workflow).map(Number).filter(Number.isFinite)) + 1;
  while (bindings.length < capacity) {
    const nodeId = String(nextId++);
    workflow[nodeId] = { class_type: 'LoadImage', inputs: { image: '' } };
    bindings.push({ nodeId, input: 'image' });
    added += 1;
    if (encoderId) {
      const inputs = asRecord((workflow[encoderId] as Json).inputs) ?? {};
      inputs['images.image_' + bindings.length] = [nodeId, 0];
      (workflow[encoderId] as Json).inputs = inputs;
    }
  }
  return { workflow, bindings, added };
}

/**
 * Drop reference slots the request does not fill. A LoadImage left with an empty
 * value resolves to the input directory itself, which ComfyUI reports as a
 * permission error rather than a missing file.
 */
export function pruneImageSlots(workflowInput: Record<string, Json>, bindingsInput: readonly { nodeId: string; input: string }[], count: number): { workflow: Record<string, Json>; bindings: { nodeId: string; input: string }[]; removed: number } {
  const workflow = structuredClone(workflowInput);
  const bindings = bindingsInput.slice(0, Math.max(count, 0));
  const keep = new Set(bindings.map((binding) => binding.nodeId));
  let removed = 0;
  for (const [id, node] of Object.entries(workflowInput)) {
    if (String((node as Json)?.class_type ?? '') !== 'LoadImage') continue;
    if (keep.has(id)) continue;
    delete workflow[id];
    removed += 1;
  }
  const encoderId = Object.keys(workflow).find((id) => (workflow[id] as Json)?.class_type === 'TextEncodeQwenImage21');
  if (encoderId) {
    const inputs = asRecord((workflow[encoderId] as Json).inputs) ?? {};
    for (const key of Object.keys(inputs)) if (key.startsWith('images.image_')) delete inputs[key];
    bindings.forEach((binding, index) => { inputs['images.image_' + (index + 1)] = [binding.nodeId, 0]; });
    (workflow[encoderId] as Json).inputs = inputs;
  }
  return { workflow, bindings, removed };
}

export function expandWorkflowSlots(definition: ComfyUIWorkflowDefinition, capacity: number): ComfyUIWorkflowDefinition {
  const { workflow, bindings, added } = expandImageSlots(definition.config.workflow as Record<string, Json>, definition.config.bindings?.images ?? [], capacity);
  if (!added) return definition;
  return { ...definition, config: { ...definition.config, workflow, bindings: { ...definition.config.bindings, images: bindings } } };
}
