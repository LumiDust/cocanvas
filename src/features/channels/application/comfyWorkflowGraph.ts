/**
 * Graph inspection and safe rewiring helpers for the graphical workflow editor.
 * Pure functions over API-format ComfyUI graphs: they only inspect or rewire
 * what is already present and never execute or mutate inputs in place.
 */
type Json = Record<string, unknown>;

const DURATION_INPUTS = ['length', 'num_frames', 'frame_count', 'video_length', 'total_frames', 'frames', 'duration', 'seconds'];

export interface BindingCandidate {
  nodeId: string;
  input: string;
  label: string;
}

function asRecord(value: unknown): Json | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined;
}

function nodeTitle(node: Json, nodeId: string, fallback: string): string {
  const title = asRecord(node._meta)?.title;
  const text = typeof title === 'string' && title.trim() ? title.trim() : fallback;
  return `${text} · #${nodeId}`;
}

export function describeGraphNode(workflowInput: Record<string, Json>, nodeId: string, input?: string): string {
  const node = asRecord(workflowInput[nodeId]);
  if (!node) return input ? `#${nodeId} · ${input}` : `#${nodeId}`;
  const className = String(node.class_type ?? '');
  const base = nodeTitle(node, nodeId, className);
  if (/LoadImage/i.test(className) && input === 'image') {
    const file = asRecord(node.inputs)?.image;
    if (typeof file === 'string' && file.trim()) return `${base} (${file.trim()})`;
  }
  return input && input !== 'output' ? `${base} · ${input}` : base;
}

function pushCandidate(list: BindingCandidate[], node: Json, nodeId: string, input: string, extra?: string): void {
  if (list.length >= 60) return;
  const className = String(node.class_type ?? '');
  const base = nodeTitle(node, nodeId, className);
  const label = extra ? `${base} (${extra})` : input === 'output' ? base : `${base} · ${input}`;
  list.push({ nodeId, input, label });
}

export interface BindingCandidates {
  prompt: BindingCandidate[];
  seed: BindingCandidate[];
  width: BindingCandidate[];
  height: BindingCandidate[];
  duration: BindingCandidate[];
  resolution: BindingCandidate[];
  aspectRatio: BindingCandidate[];
  images: BindingCandidate[];
  outputs: BindingCandidate[];
}

/** Everything the graph could plausibly serve as each binding role, for dropdown selectors. */
export function listBindingCandidates(workflowInput: Record<string, Json>): BindingCandidates {
  const result: BindingCandidates = {
    prompt: [], seed: [], width: [], height: [], duration: [], resolution: [], aspectRatio: [], images: [], outputs: [],
  };
  for (const [nodeId, rawNode] of Object.entries(workflowInput)) {
    const node = asRecord(rawNode);
    if (!node) continue;
    const className = String(node.class_type ?? '');
    const title = String(asRecord(node._meta)?.title ?? '');
    const inputs = asRecord(node.inputs) ?? {};
    for (const [input, value] of Object.entries(inputs)) {
      if (typeof value === 'object' && value !== null) continue; // link inputs are not bindable
      if (/^(prompt|positive_prompt)$/i.test(input)
        || (/TextEncode|CLIPTextEncode|Prompt/i.test(className) && /^(text|positive)$/i.test(input) && !/negative/i.test(title))) {
        pushCandidate(result.prompt, node, nodeId, input);
      } else if (/^(seed|noise_seed)$/i.test(input)) {
        pushCandidate(result.seed, node, nodeId, input);
      } else if (input === 'width') {
        pushCandidate(result.width, node, nodeId, input);
      } else if (input === 'height') {
        pushCandidate(result.height, node, nodeId, input);
      } else if (DURATION_INPUTS.includes(input)
        || (/^Primitive(?:Float|Int|Number)/i.test(className) && input === 'value')) {
        pushCandidate(result.duration, node, nodeId, input);
      } else if (/^(resolution|resolution_preset)$/i.test(input)) {
        pushCandidate(result.resolution, node, nodeId, input);
      } else if (/^(aspect_ratio|ratio)$/i.test(input)) {
        pushCandidate(result.aspectRatio, node, nodeId, input);
      }
    }
    if (/LoadImage/i.test(className) && Object.prototype.hasOwnProperty.call(inputs, 'image')) {
      const imageName = typeof inputs.image === 'string' && inputs.image.trim() ? inputs.image.trim() : undefined;
      pushCandidate(result.images, node, nodeId, 'image', imageName);
    }
    if (/^(?:SaveImage|SaveVideo|SaveAnimatedWEBP|SaveAnimatedPNG|VideoCombine|VHS_VideoCombine|SaveAudio|PreviewImage)$/i.test(className)
      || /^@?save/i.test(title)
      || /OSC:output/i.test(title)) {
      pushCandidate(result.outputs, node, nodeId, 'output');
    }
  }
  return result;
}

/** Infer whether an imported API workflow outputs video or image based on node classes. */
export function inferWorkflowMediaType(workflowInput: Record<string, Json>): 'image' | 'video' {
  for (const rawNode of Object.values(workflowInput)) {
    const className = String(asRecord(rawNode)?.class_type ?? '');
    if (/SaveVideo|CreateVideo|VHS_VideoCombine|SaveAnimated|MiniMaxH3|Wan.*|LTX.*|HunyuanVideo/i.test(className)) {
      return 'video';
    }
  }
  return 'image';
}

/** A LoRA loader node the graph already contains, in slot-declaration shape. */
export interface DetectedLoraSlot {
  nodeId: string;
  nameInput: string;
  strengthInput?: string;
}

export function detectLoraSlots(workflowInput: Record<string, Json>): DetectedLoraSlot[] {
  const slots: DetectedLoraSlot[] = [];
  for (const [nodeId, rawNode] of Object.entries(workflowInput)) {
    const node = asRecord(rawNode);
    if (!node || !/^LoraLoader/i.test(String(node.class_type ?? ''))) continue;
    const inputs = asRecord(node.inputs) ?? {};
    if (typeof inputs.lora_name !== 'string' && inputs.lora_name !== undefined) continue;
    slots.push({
      nodeId,
      nameInput: 'lora_name',
      ...(typeof inputs.strength_model === 'number' ? { strengthInput: 'strength_model' } : {}),
    });
  }
  return slots;
}

/** Read current default file and strength from a LoRA loader node in the graph. */
export function readLoraNodeDefaults(workflowInput: Record<string, Json>, slot: { nodeId: string; nameInput: string; strengthInput?: string }): { name: string; strength: number } {
  const inputs = asRecord(asRecord(workflowInput[slot.nodeId])?.inputs) ?? {};
  const name = typeof inputs[slot.nameInput] === 'string' ? (inputs[slot.nameInput] as string) : '';
  const rawStrength = slot.strengthInput ? inputs[slot.strengthInput] : undefined;
  const strength = typeof rawStrength === 'number' && Number.isFinite(rawStrength) ? rawStrength : 1;
  return { name, strength };
}

/** Update the default LoRA file or strength stored directly inside a loader node's inputs. */
export function writeLoraNodeDefaults(
  workflowInput: Record<string, Json>,
  slot: { nodeId: string; nameInput: string; strengthInput?: string },
  patch: { name?: string; strength?: number },
): Record<string, Json> {
  const workflow = structuredClone(workflowInput);
  const node = asRecord(workflow[slot.nodeId]);
  if (!node) return workflow;
  const inputs = { ...(asRecord(node.inputs) ?? {}) };
  if (patch.name !== undefined) inputs[slot.nameInput] = patch.name;
  if (patch.strength !== undefined && slot.strengthInput) inputs[slot.strengthInput] = Math.min(2, Math.max(0, patch.strength));
  node.inputs = inputs;
  return workflow;
}

/** The node that feeds the model path, plus the file it loads. */
export function findBaseModelNode(workflowInput: Record<string, Json>): { nodeId: string; file: string; className: string } | undefined {
  for (const [nodeId, rawNode] of Object.entries(workflowInput)) {
    const node = asRecord(rawNode);
    if (!node) continue;
    const className = String(node.class_type ?? '');
    if (!/^(UNETLoader|CheckpointLoaderSimple|UnetLoaderGGUF|UnetLoaderGGUFAdvanced|CheckpointLoader)$/i.test(className)) continue;
    const inputs = asRecord(node.inputs) ?? {};
    const file = inputs.unet_name ?? inputs.ckpt_name;
    if (typeof file === 'string' && file.trim()) return { nodeId, file, className };
  }
  return undefined;
}

export interface InsertedLora {
  workflow: Record<string, Json>;
  nodeId: string;
  rewired: string[];
}

/**
 * Insert a model-only LoRA loader between the base model node and its consumers:
 * every `model`/`unet` input that pointed at the base now points at the loader.
 */
export function insertLoraLoaderNode(workflowInput: Record<string, Json>, options: { defaultLoraFile?: string; baseNodeId?: string } = {}): InsertedLora {
  const workflow = structuredClone(workflowInput) as Record<string, Json>;
  const base = options.baseNodeId ?? findBaseModelNode(workflow)?.nodeId;
  if (!base || !asRecord(workflow[base])) throw new Error('graph has no base model node to wire after');
  const consumers: { nodeId: string; input: string }[] = [];
  for (const [nodeId, rawNode] of Object.entries(workflow)) {
    if (nodeId === base) continue;
    const node = asRecord(rawNode);
    const inputs = node ? asRecord(node.inputs) : undefined;
    if (!inputs) continue;
    for (const [input, value] of Object.entries(inputs)) {
      if (Array.isArray(value) && value[0] === base && value[1] === 0 && /^(model|unet)$/i.test(input)) {
        consumers.push({ nodeId, input });
      }
    }
  }
  if (!consumers.length) throw new Error('no model input consumes the base node; nothing to rewire');
  const nodeId = String(Math.max(-1, ...Object.keys(workflow).map(Number).filter(Number.isFinite)) + 1);
  workflow[nodeId] = {
    class_type: 'LoraLoaderModelOnly',
    inputs: { lora_name: options.defaultLoraFile ?? '', strength_model: 1, model: [base, 0] },
  };
  for (const consumer of consumers) {
    (asRecord((workflow[consumer.nodeId] as Json).inputs) as Json)[consumer.input] = [nodeId, 0];
  }
  return { workflow, nodeId, rewired: consumers.map((consumer) => `${consumer.nodeId}.${consumer.input}`) };
}

/**
 * Remove a LoRA loader node from the graph cleanly by restoring downstream links
 * back to its upstream model/clip inputs. Returns `removed: false` if the node
 * cannot be bypassed safely (for instance, missing upstream model link).
 */
export function removeLoraLoaderNode(workflowInput: Record<string, Json>, nodeId: string): { workflow: Record<string, Json>; removed: boolean; rewired: number } {
  const workflow = structuredClone(workflowInput) as Record<string, Json>;
  const target = asRecord(workflow[nodeId]);
  if (!target || !/^LoraLoader/i.test(String(target.class_type ?? ''))) {
    return { workflow, removed: false, rewired: 0 };
  }
  const inputs = asRecord(target.inputs) ?? {};
  const upstreamModel = Array.isArray(inputs.model) ? inputs.model : null;
  const upstreamClip = Array.isArray(inputs.clip) ? inputs.clip : null;
  let rewired = 0;
  for (const [otherId, rawOther] of Object.entries(workflow)) {
    if (otherId === nodeId) continue;
    const otherInputs = asRecord(asRecord(rawOther)?.inputs);
    if (!otherInputs) continue;
    for (const [inputName, value] of Object.entries(otherInputs)) {
      if (!Array.isArray(value) || value[0] !== nodeId) continue;
      if (value[1] === 0 && upstreamModel) {
        otherInputs[inputName] = [...upstreamModel];
        rewired += 1;
      } else if (value[1] === 1 && upstreamClip) {
        otherInputs[inputName] = [...upstreamClip];
        rewired += 1;
      } else {
        // Cannot safely rewire an unknown output slot; abort removal.
        return { workflow: structuredClone(workflowInput), removed: false, rewired: 0 };
      }
    }
  }
  delete workflow[nodeId];
  return { workflow, removed: true, rewired };
}
