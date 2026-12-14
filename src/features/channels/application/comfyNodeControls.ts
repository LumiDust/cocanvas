import { detectLoraSlots, findBaseModelNode, insertLoraLoaderNode } from './comfyWorkflowGraph';
import type { LoraSlot } from './loraBinding';

type Graph = Record<string, Record<string, unknown>>;
export const AUTO_LORA = 'studio_auto';

export function nodeControls(graph: Graph, declared: LoraSlot[] = []) {
  const slots: LoraSlot[] = declared.length ? declared : detectLoraSlots(graph);
  const steps = Object.entries(graph).filter(([, node]) =>
    /^(BasicScheduler|KSampler|KSamplerAdvanced)$/.test(String(node.class_type))
    && Number.isInteger((node.inputs as Record<string, unknown>)?.steps));
  const scheduler = steps.length === 1 ? steps[0][0] : undefined;
  const base = findBaseModelNode(graph);
  const loaders = Object.values(graph).filter(node => findBaseModelNode({ node }));
  let automatic = false;
  if (base && loaders.length === 1 && !slots.length) {
    automatic = Object.values(graph).some(node => Object.entries(node.inputs ?? {}).some(([key, link]) =>
      /^(model|unet)$/i.test(key) && Array.isArray(link) && link[0] === base.nodeId && link[1] === 0));
  }
  return { slots, automatic, scheduler, base };
}

export function prepareNodeControls(graph: Graph, declared: LoraSlot[] | undefined, params?: Record<string, unknown> | null) {
  const { slots, automatic, scheduler } = nodeControls(graph, declared);
  const steps = params?.comfySteps;
  if (steps !== undefined) {
    if (!scheduler || typeof steps !== 'number' || !Number.isInteger(steps) || steps < 1 || steps > 100)
      throw new Error('ComfyUI 采样步数需要唯一的采样器，且必须为 1–100 的整数。');
    (graph[scheduler].inputs as Record<string, unknown>).steps = steps;
  }
  const picks = params?.loras as Record<string, unknown> | undefined;
  if (!picks?.[AUTO_LORA] || slots.some(slot => slot.capability === AUTO_LORA)) return { graph, slots };
  if (!automatic) throw new Error('当前工作流无法自动接入 LoRA，请在工作流配置中指定槽位。');
  const selection = picks[AUTO_LORA] as { name?: string };
  if (!selection.name?.trim()) throw new Error('请选择 LoRA 文件。');
  const inserted = insertLoraLoaderNode(graph, { defaultLoraFile: selection.name });
  return { graph: inserted.workflow, slots: [{
    nodeId: inserted.nodeId, nameInput: 'lora_name', strengthInput: 'strength_model', capability: AUTO_LORA,
  }] };
}
