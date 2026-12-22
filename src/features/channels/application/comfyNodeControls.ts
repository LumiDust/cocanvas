import { detectLoraSlots, findBaseModelNode, insertLoraLoaderNode, removeLoraLoaderNode } from './comfyWorkflowGraph';
import { isLoraDisabled, type LoraSlot } from './loraBinding';

type Graph = Record<string, Record<string, unknown>>;
export const AUTO_LORA = 'studio_auto';

export function autoLoraKeys(extra?: Record<string, unknown> | null) {
  const picks = extra?.loras;
  return picks && typeof picks === 'object' ? Object.keys(picks)
    .filter(key => /^studio_auto(?:_[1-9]\d*)?$/.test(key))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })) : [];
}

export function nodeControls(graph: Graph, declared: LoraSlot[] = []) {
  const slots: LoraSlot[] = declared.length ? declared : detectLoraSlots(graph);
  const steps = Object.entries(graph).filter(([, node]) =>
    /^(BasicScheduler|KSampler|KSamplerAdvanced)$/.test(String(node.class_type))
    && Number.isInteger((node.inputs as Record<string, unknown>)?.steps));
  const scheduler = steps.length === 1 ? steps[0][0] : undefined;
  const base = findBaseModelNode(graph);
  const loaders = Object.values(graph).filter(node => findBaseModelNode({ node }));
  let automatic = false;
  if (base && loaders.length === 1) {
    automatic = Object.values(graph).some(node => Object.entries(node.inputs ?? {}).some(([key, link]) =>
      /^(model|unet)$/i.test(key) && Array.isArray(link) && link[0] === base.nodeId && link[1] === 0));
  }
  return { slots, automatic, scheduler, base };
}

export function prepareNodeControls(graph: Graph, declared: LoraSlot[] | undefined, params?: Record<string, unknown> | null) {
  const { slots: fixed, automatic, scheduler } = nodeControls(graph, declared);
  const slots: LoraSlot[] = [];
  // Bypass on the task graph only. A disabled loader must not even require its file.
  for (const slot of fixed) {
    if (!isLoraDisabled(params, slot.capability ?? slot.nodeId)) {
      slots.push(slot);
      continue;
    }
    const result = removeLoraLoaderNode(graph, slot.nodeId);
    if (!result.removed) throw new Error(`无法安全停用 LoRA #${slot.nodeId}，请检查工作流的模型和 CLIP 连线。`);
    graph = result.workflow;
  }
  const steps = params?.comfySteps;
  if (steps !== undefined) {
    if (!scheduler || typeof steps !== 'number' || !Number.isInteger(steps) || steps < 1 || steps > 100)
      throw new Error('ComfyUI 采样步数需要唯一的采样器，且必须为 1–100 的整数。');
    (graph[scheduler].inputs as Record<string, unknown>).steps = steps;
  }
  const picks = params?.loras as Record<string, unknown> | undefined;
  const keys = autoLoraKeys(params).filter(key => !fixed.some(slot => slot.capability === key));
  if (!keys.length) return { graph, slots };
  if (!automatic) throw new Error('当前工作流无法自动接入 LoRA，请在工作流配置中指定槽位。');
  const combined = [...slots];
  let chain = graph;
  let baseNodeId: string | undefined;
  const files = new Set<string>();
  for (const capability of keys) {
    const selection = picks?.[capability] as { name?: string } | undefined;
    const file = selection?.name?.trim();
    if (!file || files.has(file)) throw new Error('请选择不同的 LoRA 文件。');
    files.add(file);
    const inserted = insertLoraLoaderNode(chain, { defaultLoraFile: file, baseNodeId });
    chain = inserted.workflow;
    baseNodeId = inserted.nodeId;
    combined.push({ nodeId: baseNodeId, nameInput: 'lora_name', strengthInput: 'strength_model', capability });
  }
  return { graph: chain, slots: combined };
}
