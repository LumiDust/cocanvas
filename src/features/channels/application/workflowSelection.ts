import { detectComfyUIBindings } from '../adapters/comfyui/bindings';
import type { ComfyUIWorkflowCollection, ComfyUIWorkflowDefinition } from './comfyWorkflows';

/** What a saved ComfyUI workflow can actually accept, derived from the graph, not from its name. */
export interface ComfyWorkflowCapability {
  id: string;
  name: string;
  mediaType: "image" | "video";
  imageSlots: number;
  hasPrompt: boolean;
  hasDuration: boolean;
  hasResolution: boolean;
  hasDimensions: boolean;
  hasOutput: boolean;
}

export interface ComfyWorkflowRequirement {
  mediaType: "image" | "video";
  referenceImages?: number;
  needsDuration?: boolean;
  needsResolution?: boolean;
}

export interface ComfyWorkflowRejection {
  workflowId: string;
  reasons: string[];
}

export type ComfyWorkflowSelection =
  | { ok: true; workflow: ComfyUIWorkflowDefinition; capability: ComfyWorkflowCapability }
  | { ok: false; rejections: ComfyWorkflowRejection[] };

function imageSlotCount(workflow: unknown, explicit: number): number {
  const detected = detectComfyUIBindings(workflow, 1);
  const detectedSlots = Object.keys(detected).filter((key) => key.startsWith("image")).length;
  return Math.max(explicit, detectedSlots);
}

export function describeComfyWorkflow(definition: ComfyUIWorkflowDefinition): ComfyWorkflowCapability {
  const { config } = definition;
  const detected = detectComfyUIBindings(config.workflow, 1);
  const explicit = config.bindings ?? {};
  const explicitImages = explicit.images?.length ?? 0;
  return {
    id: definition.id,
    name: definition.name,
    mediaType: definition.mediaType,
    imageSlots: imageSlotCount(config.workflow, explicitImages),
    hasPrompt: Boolean(explicit.prompt ?? detected.prompt.binding),
    hasDuration: Boolean(explicit.duration ?? detected.duration.binding),
    hasResolution: Boolean(explicit.resolution ?? explicit.aspectRatio),
    hasDimensions: Boolean((explicit.width ?? detected.width.binding) && (explicit.height ?? detected.height.binding)),
    hasOutput: Boolean((config.outputNodeIds?.length ?? 0) || detected.output.binding),
  };
}

export function describeComfyWorkflows(collection: ComfyUIWorkflowCollection): ComfyWorkflowCapability[] {
  return collection.workflows.map(describeComfyWorkflow);
}

function rejectionReasons(capability: ComfyWorkflowCapability, requirement: ComfyWorkflowRequirement): string[] {
  const reasons: string[] = [];
  if (capability.mediaType !== requirement.mediaType) {
    reasons.push(requirement.mediaType === "video" ? "该工作流输出图片，不是视频" : "该工作流输出视频，不是图片");
  }
  const needed = requirement.referenceImages ?? 0;
  if (needed > capability.imageSlots) reasons.push("参考图槽位不足：需要 " + needed + "，实际 " + capability.imageSlots);
  if (requirement.needsDuration && !capability.hasDuration) reasons.push("未绑定时长或帧数输入");
  if (requirement.needsResolution && !capability.hasResolution && !capability.hasDimensions) reasons.push("未绑定分辨率或宽高输入");
  if (!capability.hasPrompt) reasons.push("未绑定提示词输入");
  if (!capability.hasOutput) reasons.push("未绑定输出节点");
  return reasons;
}

function fitScore(capability: ComfyWorkflowCapability, requirement: ComfyWorkflowRequirement): number {
  const needed = requirement.referenceImages ?? 0;
  const spare = capability.imageSlots - needed;
  const extras = (capability.hasDuration && !requirement.needsDuration ? 1 : 0)
    + (capability.hasResolution && !requirement.needsResolution ? 1 : 0);
  return spare * 10 + extras;
}

/**
 * Pick the saved workflow that fits the task instead of the one currently selected in settings.
 * Ties prefer the tightest reference-slot fit, then the name, so the same task always resolves identically.
 */
export function selectComfyWorkflow(
  collection: ComfyUIWorkflowCollection,
  requirement: ComfyWorkflowRequirement,
): ComfyWorkflowSelection {
  const described = collection.workflows.map((workflow) => ({ workflow, capability: describeComfyWorkflow(workflow) }));
  const usable = described.filter((entry) => rejectionReasons(entry.capability, requirement).length === 0);
  if (!usable.length) {
    return {
      ok: false,
      rejections: described.map((entry) => ({ workflowId: entry.capability.id, reasons: rejectionReasons(entry.capability, requirement) })),
    };
  }
  usable.sort((left, right) => fitScore(left.capability, requirement) - fitScore(right.capability, requirement)
    || left.capability.name.localeCompare(right.capability.name));
  return { ok: true, workflow: usable[0].workflow, capability: usable[0].capability };
}
