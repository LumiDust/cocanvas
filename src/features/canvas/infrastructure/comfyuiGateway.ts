import { connectQwenEdit } from '@/features/channels/adapters/comfyui/qwenStoryboard';
import type { CustomHttpMultipartBody, GenerateRequest } from '@/commands/ai';
import { resolveImageOutputGeometry } from '@/features/canvas/application/imageOutputGeometry';
import type { VideoInputSchema } from '@/features/canvas/application/videoInputSchema';
import type { CustomProviderConfig } from '@/stores/customProvidersStore';
import { asRecord, cloneWorkflow, historyError, nodeInputs, nonemptyString, outputFile, safeKey, setInput, uploadedImageName, videoSlots, videoFormat, type ComfyOutputFile } from '@/features/channels/adapters/comfyui/workflow';
import { resolveComfyUIWorkflow } from '@/features/channels/application/comfyWorkflows';
import { referencePlan, type ReferenceLimits } from '@/features/channels/application/comfyImageSlots';
import { videoContinuation } from '@/features/channels/adapters/comfyui/videoContinuation';
import { stockVideoUpscale } from '@/features/channels/adapters/comfyui/stockVideoUpscale';

type JsonRecord = Record<string, unknown>;

export interface ComfyUIInputBinding {
  nodeId: string;
  input: string;
}

export interface ComfyUIBindings {
  prompt?: ComfyUIInputBinding;
  seed?: ComfyUIInputBinding;
  width?: ComfyUIInputBinding;
  height?: ComfyUIInputBinding;
  duration?: ComfyUIInputBinding;
  resolution?: ComfyUIInputBinding;
  aspectRatio?: ComfyUIInputBinding;
  images: ComfyUIInputBinding[];
}

export interface ComfyUIConfig {
  referenceLimits?: ReferenceLimits;
  workflow: Record<string, JsonRecord>;
  bindings: ComfyUIBindings;
  outputNodeIds: string[];
  pollIntervalMs: number;
  pollTimeoutMs: number;
  mediaType?: 'image' | 'video';
}

export interface ComfyUITransport {
  json: (path: string, method: 'GET' | 'POST', body?: unknown) => Promise<unknown>;
  multipart: (path: string, body: CustomHttpMultipartBody) => Promise<unknown>;
  url: (path: string, query: Record<string, string>) => string;
}

export type ComfyUITemplateId = 'text-to-image' | 'image-to-image';

export function createComfyUIWorkflowTemplate(id: ComfyUITemplateId, checkpoint = ''): Pick<ComfyUIConfig, 'workflow' | 'bindings' | 'outputNodeIds'> {
  const workflow: Record<string, JsonRecord> = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: 'low quality, blurry', clip: ['1', 1] } },
    '6': {
      class_type: 'KSampler',
      inputs: {
        seed: 0, steps: 24, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: id === 'image-to-image' ? 0.65 : 1,
        model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: id === 'image-to-image' ? ['5', 0] : ['4', 0],
      },
    },
    '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['1', 2] } },
    '8': { class_type: 'SaveImage', inputs: { filename_prefix: 'Storyboard', images: ['7', 0] } },
  };
  if (id === 'image-to-image') {
    workflow['4'] = { class_type: 'LoadImage', inputs: { image: '' } };
    workflow['5'] = { class_type: 'VAEEncode', inputs: { pixels: ['4', 0], vae: ['1', 2] } };
  } else {
    workflow['4'] = { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } };
  }
  return {
    workflow,
    bindings: {
      prompt: { nodeId: '2', input: 'text' },
      seed: { nodeId: '6', input: 'seed' },
      ...(id === 'text-to-image' ? { width: { nodeId: '4', input: 'width' }, height: { nodeId: '4', input: 'height' } } : {}),
      images: id === 'image-to-image' ? [{ nodeId: '4', input: 'image' }] : [],
    },
    outputNodeIds: ['8'],
  };
}

export function getComfyUITemplateCheckpoint(workflowInput: unknown): string {
  const workflow = asRecord(workflowInput);
  const loader = Object.values(workflow ?? {}).find((node) => nonemptyString(asRecord(node)?.class_type) === 'CheckpointLoaderSimple');
  return nonemptyString(asRecord(asRecord(loader)?.inputs)?.ckpt_name);
}

export function withComfyUITemplateCheckpoint(workflowInput: unknown, checkpoint: string): Record<string, JsonRecord> {
  const workflow = cloneWorkflow(workflowInput);
  const loader = Object.values(workflow).find((node) => nonemptyString(node.class_type) === 'CheckpointLoaderSimple');
  const inputs = asRecord(loader?.inputs);
  if (!inputs) throw new Error('ComfyUI 模板缺少 CheckpointLoaderSimple 节点。');
  inputs.ckpt_name = checkpoint.trim();
  return workflow;
}

export async function listComfyUICheckpoints(transport: ComfyUITransport): Promise<string[]> {
  const names = (payload: unknown): string[] => Array.isArray(payload)
    ? payload.filter((value): value is string => typeof value === 'string' && Boolean(value.trim())).map((value) => value.trim())
    : [];
  try {
    const direct = names(await transport.json('/models/checkpoints', 'GET'));
    if (direct.length > 0) return direct;
  } catch { /* Older ComfyUI versions expose the list only through object_info. */ }
  const info = asRecord(await transport.json('/object_info/CheckpointLoaderSimple', 'GET'));
  const loader = asRecord(info?.CheckpointLoaderSimple);
  const required = asRecord(asRecord(loader?.input)?.required);
  const choices = required?.ckpt_name;
  return names(Array.isArray(choices) ? choices[0] : null);
}

export class ComfyUIExecutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ComfyUIExecutionError';
  }
}



function parseBinding(value: unknown, label: string): ComfyUIInputBinding | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const raw = asRecord(value);
  const nodeId = nonemptyString(raw?.nodeId);
  const input = nonemptyString(raw?.input);
  if (!safeKey(nodeId) || !safeKey(input)) {
    throw new Error(`ComfyUI ${label} 映射需要有效的节点 ID 和输入字段名。`);
  }
  return { nodeId, input };
}

function parseBindings(value: unknown): ComfyUIBindings {
  const raw = asRecord(value) ?? {};
  const images = raw.images === undefined ? [] : raw.images;
  if (!Array.isArray(images)) throw new Error('ComfyUI 参考图映射必须是数组。');
  return {
    prompt: parseBinding(raw.prompt, '提示词'),
    seed: parseBinding(raw.seed, '种子'),
    width: parseBinding(raw.width, '宽度'),
    height: parseBinding(raw.height, '高度'),
    duration: parseBinding(raw.duration, '时长'),
    resolution: parseBinding(raw.resolution, '分辨率'),
    aspectRatio: parseBinding(raw.aspectRatio, '画幅比例'),
    images: images.map((entry, index) => {
      const binding = parseBinding(entry, `参考图 ${index + 1}`);
      if (!binding) throw new Error(`ComfyUI 参考图 ${index + 1} 映射不能为空。`);
      return binding;
    }),
  };
}


function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0
    ? Math.min(max, Math.max(min, Math.floor(number)))
    : fallback;
}

export function isComfyUIProvider(cfg: Pick<CustomProviderConfig, 'apiStyle'>): boolean {
  return cfg.apiStyle === 'comfyui';
}

export function parseComfyUIConfig(cfg: CustomProviderConfig, modelId?: string): ComfyUIConfig {
  const selected = resolveComfyUIWorkflow(cfg, modelId);
  const raw = selected.config;
  const outputNodeIds = raw.outputNodeIds === undefined ? [] : raw.outputNodeIds;
  if (!Array.isArray(outputNodeIds) || outputNodeIds.some((item) => !safeKey(nonemptyString(item)))) {
    throw new Error('ComfyUI 输出节点 ID 必须是有效字符串数组。');
  }
  const workflow = cloneWorkflow(raw.workflow);
  for (const nodeId of outputNodeIds) {
    if (!Object.prototype.hasOwnProperty.call(workflow, nodeId)) {
      throw new Error(`ComfyUI 输出节点 ${nodeId} 不在工作流中。`);
    }
  }
  return {
    workflow,
    mediaType: selected.mediaType,
    referenceLimits: raw.referenceLimits,
    // LoRA slots are not scalar bindings; keep them alongside the parsed ones.
    bindings: {
      ...parseBindings(raw.bindings),
      ...(raw.bindings?.loras?.length ? { loras: raw.bindings.loras } : {}),
      ...(typeof raw.bindings?.maxImages === 'number' ? { maxImages: raw.bindings.maxImages } : {}),
    } as ComfyUIConfig['bindings'],
    outputNodeIds: outputNodeIds as string[],
    pollIntervalMs: boundedNumber(raw.pollIntervalMs, 1500, 500, 10000),
    pollTimeoutMs: boundedNumber(raw.pollTimeoutMs, 10 * 60 * 1000, 5000, 30 * 60 * 1000),
  };
}


function findInput(
  workflow: Record<string, JsonRecord>,
  classPattern: RegExp,
  input: string,
): ComfyUIInputBinding | undefined {
  const matches = Object.entries(workflow).filter(([, node]) =>
    classPattern.test(nonemptyString(node.class_type))
    && Object.prototype.hasOwnProperty.call(asRecord(node.inputs) ?? {}, input)
  );
  return matches.length === 1 ? { nodeId: matches[0][0], input } : undefined;
}

const LOCAL_H3_NODE = /^MiniMaxH3(?:ImageToVideo|ReferenceToVideo)$/;
const LOAD_IMAGE_NODE = /LoadImage/i;
const DURATION_INPUTS = ['length', 'num_frames', 'frame_count', 'video_length', 'total_frames', 'frames', 'duration', 'seconds'];
const LOCAL_H3_GEOMETRY_NODE = /^(?:MiniMaxH3(?:ImageToVideo|ReferenceToVideo)|EmptyMiniMaxH3LatentAV)$/;
const H3_SIZES: Record<string, [number, number]> = {
  '16:9': [1344, 768], '9:16': [768, 1344], '1:1': [768, 768],
  '4:3': [1024, 768], '3:4': [768, 1024],
};

// Aligned dimensions for the short and long sides of a local H3 widescreen clip.
const H3_TIERS: Record<string, [number, number]> = {
  '384P': [384, 672], '480P': [480, 832], '576P': [576, 1024], '640P': [640, 1120],
};
function fitH3Preview(width: number, height: number, [short, long]: [number, number]): [number, number] {
  const scale = Math.min(short / Math.min(width, height), long / Math.max(width, height));
  const align = (side: number) => Math.max(32, Math.round(side * scale / 32) * 32);
  return [align(width), align(height)];
}

export function isLocalH3Workflow(workflowInput: unknown): boolean {
  return Object.values(asRecord(workflowInput) ?? {}).some((node) => LOCAL_H3_NODE.test(nonemptyString(asRecord(node)?.class_type)));
}

function findInputAmong(
  workflow: Record<string, JsonRecord>,
  classPattern: RegExp,
  inputs: string[],
): ComfyUIInputBinding | undefined {
  const matches: ComfyUIInputBinding[] = [];
  for (const [nodeId, node] of Object.entries(workflow)) {
    if (!classPattern.test(nonemptyString(node.class_type))) continue;
    const values = asRecord(node.inputs) ?? {};
    for (const input of inputs) {
      if (Object.prototype.hasOwnProperty.call(values, input) && !Array.isArray(values[input])) matches.push({ nodeId, input });
    }
    if (matches.length > 1) return undefined;
  }
  return matches.length === 1 ? matches[0] : undefined;
}

/** Explicit `OSC:<parameter>` title markers let a graph bind an input no class-name rule can find. */
function findMarkedInput(workflow: Record<string, JsonRecord>, parameter: string): ComfyUIInputBinding | undefined {
  const pattern = new RegExp('(?:OSC|ARCREEL):' + parameter + '\\b', 'i');
  for (const [nodeId, node] of Object.entries(workflow)) {
    const title = nonemptyString(asRecord(node._meta)?.title ?? node.title);
    if (!pattern.test(title)) continue;
    const values = asRecord(node.inputs) ?? {};
    const numeric = Object.keys(values).filter((key) => typeof values[key] === 'number');
    if (numeric.length === 1) return { nodeId, input: numeric[0] };
  }
  return undefined;
}

export function suggestComfyUIBindings(workflowInput: unknown): ComfyUIBindings {
  const workflow = cloneWorkflow(workflowInput);
  const imageNodes = Object.entries(workflow).filter(([, node]) =>
    LOAD_IMAGE_NODE.test(nonemptyString(node.class_type))
    && Object.prototype.hasOwnProperty.call(asRecord(node.inputs) ?? {}, 'image')
  );
  return {
    prompt: videoContinuation(workflow)?.prompt ?? findInput(workflow, LOCAL_H3_NODE, 'prompt') ?? findInput(workflow, /^TextEncodeQwenImage21$/i, 'prompt')
      ?? findInput(workflow, /^CLIPTextEncode$/i, 'text'),
    seed: findInput(workflow, /^KSampler$/i, 'seed')
      ?? findInput(workflow, /^(?:KSamplerAdvanced|RandomNoise)$/i, 'noise_seed'),
    width: findInput(workflow, LOCAL_H3_GEOMETRY_NODE, 'width') ?? findInput(workflow, /^EmptyLatentImage$/i, 'width'),
    height: findInput(workflow, LOCAL_H3_GEOMETRY_NODE, 'height') ?? findInput(workflow, /^EmptyLatentImage$/i, 'height'),
    duration: findMarkedInput(workflow, 'duration')
      ?? findInput(workflow, LOCAL_H3_GEOMETRY_NODE, 'length')
      ?? findInputAmong(workflow, LOCAL_H3_GEOMETRY_NODE, DURATION_INPUTS)
      ?? findInputAmong(workflow, /MiniMax|H3/i, DURATION_INPUTS),
    images: imageNodes.map(([nodeId]) => ({ nodeId, input: 'image' })),
  };
}

function effectiveBindings(config: ComfyUIConfig): ComfyUIBindings {
  const suggested = suggestComfyUIBindings(config.workflow);
  const result = { ...suggested };
  for (const key of ['prompt', 'seed', 'width', 'height', 'duration', 'resolution', 'aspectRatio'] as const) {
    if (config.bindings[key]) result[key] = config.bindings[key];
  }
  result.images = config.bindings.images.length ? config.bindings.images : suggested.images;
  return result;
}

function bindingValue(config: ComfyUIConfig, binding: ComfyUIInputBinding | undefined): unknown {
  if (!binding) return undefined;
  const inputs = nodeInputs(config.workflow, binding.nodeId);
  if (!Object.prototype.hasOwnProperty.call(inputs, binding.input)) {
    throw new Error(`ComfyUI 节点 ${binding.nodeId} 没有输入字段 ${binding.input}。`);
  }
  return inputs[binding.input];
}

export function getComfyUIReferenceRequirements(config: ComfyUIConfig): { min: number; max: number } {
  return referencePlan({ ...config, bindings: { ...config.bindings, images: effectiveBindings(config).images } }).images;
}

function checkedContinuation(config: ComfyUIConfig) {
  const operation = config.mediaType === 'video' && videoContinuation(config.workflow);
  if (!operation) return;
  const bindings = effectiveBindings(config);
  if (bindings.prompt?.nodeId !== operation.prompt.nodeId || bindings.prompt.input !== operation.prompt.input ||
      bindings.images.length || bindings.width || bindings.height || bindings.duration || bindings.resolution ||
      bindings.aspectRatio || bindings.seed ||
      (config.outputNodeIds.length && (config.outputNodeIds.length !== 1 || config.outputNodeIds[0] !== operation.output))) {
    throw new Error('视频接续需要使用同一段提示词、工作流内置尺寸与时长，并输出裁剪后的成片。请重新导入接续副本。');
  }
  return operation;
}

export function getComfyUIVideoCapabilities(config: ComfyUIConfig): {
  inputSchema: VideoInputSchema;
  supportedDurations: string[];
  supportedResolutions: string[];
  supportedAspectRatios: string[];
  stockVideoUpscale?: true;
  videoContinuation?: true;
} {
  const stock = config.mediaType === 'video' && stockVideoUpscale(config.workflow);
  const bindings = effectiveBindings(config);
  const h3 = isLocalH3Workflow(config.workflow);
  const refs = getComfyUIReferenceRequirements(config);
  const videos = referencePlan(config).videos;
  const value = (binding: ComfyUIInputBinding | undefined) => bindingValue(config, binding);
  const dimension = `${value(bindings.width)}x${value(bindings.height)}`;
  return {
    ...(stock ? { stockVideoUpscale: true as const } : {}),
    ...(checkedContinuation(config) ? { videoContinuation: true as const } : {}),
    inputSchema: {
      imageModes: ['reference'],
      images: { enabled: refs.max > 0, ...refs, roles: ['reference'], requireImageHost: false },
      video: { enabled: videos.max > 0, ...videos, field: videos.max ? 'reference_videos' : '' },
      audio: { enabled: false, min: 0, max: 0, field: '' },
    },
    supportedDurations: h3 && bindings.duration ? Array.from({ length: 11 }, (_, i) => String(i + 5))
      : bindings.duration ? [String(value(bindings.duration))] : ['workflow'],
    supportedResolutions: h3 && bindings.width && bindings.height ? ['768P', ...Object.keys(H3_TIERS)]
      : bindings.resolution ? [String(value(bindings.resolution))]
        : /^\d+x\d+$/.test(dimension) ? [dimension] : ['workflow'],
    supportedAspectRatios: h3 && bindings.width && bindings.height ? Object.keys(H3_SIZES)
      : bindings.aspectRatio ? [String(value(bindings.aspectRatio))] : ['auto'],
  };
}

export function suggestComfyUIOutputNodes(workflowInput: unknown): string[] {
  const workflow = cloneWorkflow(workflowInput);
  return Object.entries(workflow)
    .filter(([, node]) => /(?:SaveImage|SaveVideo|SaveAnimated|VideoCombine|VHS_)/i.test(nonemptyString(node.class_type)))
    .map(([nodeId]) => nodeId);
}

export function prepareComfyUIWorkflow(
  config: ComfyUIConfig,
  request: GenerateRequest,
  uploadedNames: string[] = [],
  uploadedVideos?: string[],
): Record<string, JsonRecord> {
  return prepareComfyTask(config, request, uploadedNames, uploadedVideos).workflow;
}

export function prepareComfyTask(config: ComfyUIConfig, request: GenerateRequest, uploadedNames: string[], uploadedVideos?: string[]) {
  const imageCount = request.reference_images?.length ?? 0;
  const count = request.reference_videos?.length ?? 0;
  const stock = config.mediaType === 'video' && stockVideoUpscale(config.workflow);
  if (stock) {
    if (request.prompt.trim()) throw new Error('此视频超分工作流不使用提示词，请清空文字和提示词预设。');
    if (imageCount || count !== 1 || request.reference_audios?.length || uploadedNames.length ||
      (uploadedVideos && (uploadedVideos.length !== 1 || !uploadedVideos[0]?.trim())))
      throw new Error('此视频超分工作流需要一段画布视频，不接受额外图片或音频。');
    if (Object.entries(config.bindings).some(([key, value]) => key === 'images'
      ? Array.isArray(value) && value.length > 0 : value != null) ||
      (config.outputNodeIds.length && (config.outputNodeIds.length !== 1 || config.outputNodeIds[0] !== stock.output)))
      throw new Error('视频超分工作流的固定输入输出不能改绑。');
    const workflow = cloneWorkflow(config.workflow);
    if (uploadedVideos) setInput(workflow, { nodeId: stock.input, input: 'file' }, uploadedVideos[0]);
    return { config: { ...config, outputNodeIds: [stock.output] }, workflow };
  }
  const continuation = checkedContinuation(config);
  if (continuation) {
    if (!request.prompt.trim()) throw new Error('请描述下一段视频的内容。');
    if (imageCount || count !== 1 || !request.reference_videos?.[0]?.trim() ||
      request.reference_audios?.length || uploadedNames.length ||
      (uploadedVideos && (uploadedVideos.length !== 1 || !uploadedVideos[0]?.trim()))) {
      throw new Error('视频接续只接受一段画布视频，音频从源视频读取。');
    }
    const workflow = cloneWorkflow(config.workflow);
    setInput(workflow, continuation.prompt, request.prompt);
    if (uploadedVideos) setInput(workflow, { nodeId: continuation.input, input: 'file' }, uploadedVideos[0]);
    return { config: { ...config, outputNodeIds: [continuation.output] }, workflow };
  }
  const plan = referencePlan({ ...config, bindings: { ...config.bindings, images: effectiveBindings(config).images } });
  if (imageCount < plan.images.min) throw new Error(`工作流至少需要 ${plan.images.min} 张画布参考图。`);
  if (imageCount > plan.images.max) throw new Error(`工作流只有 ${plan.images.max} 个参考图输入，画布传入 ${imageCount} 张。`);
  if (count > plan.videos.max && plan.videos.max) throw new Error(`当前工作流最多支持 ${plan.videos.max} 个参考视频。`);
  if (count < plan.videos.min) throw new Error(`请在画布连接至少 ${plan.videos.min} 个参考视频。`);
  const firstDynamicImage = imageCount > 0 && !Object.values(config.workflow).some(node => node.class_type === 'LoadImage');
  const adapted = plan.resize(imageCount, count);
  config = { ...config, workflow: adapted.workflow, bindings: { ...config.bindings, images: adapted.bindings } };
  const workflow = cloneWorkflow(config.workflow);
  const bindings = effectiveBindings(config);
  // Validate every configured input before any upload, including an unused seed/image slot.
  for (const [name, binding] of Object.entries(bindings)) {
    if (name === 'loras') continue;
    if (Array.isArray(binding)) binding.forEach((item) => bindingValue(config, item));
    else if (binding) bindingValue(config, binding);
  }
  if (!bindings.prompt) throw new Error('请选择 ComfyUI 提示词节点及其输入字段。');
  setInput(workflow, bindings.prompt, request.prompt);

  const seedValue = Number(request.extra_params?.seed);
  if (bindings.seed && Number.isFinite(seedValue) && request.extra_params?.seed !== undefined) {
    setInput(workflow, bindings.seed, Math.floor(seedValue));
  }
  const h3 = isLocalH3Workflow(workflow);
  const video = config.mediaType === 'video' || h3;
  const videos = video ? videoSlots(workflow) : [];
  const videoCount = request.reference_videos?.length ?? 0;
  if (request.reference_audios?.length || (videoCount && !videos.length)) {
    throw new Error('当前工作流不接受此素材，请检查视频和音频输入。');
  }
  if (videoCount > videos.length) throw new Error(`当前工作流最多支持 ${videos.length} 个参考视频。`);
  const required = videos.filter(slot => slot.required).length;
  if (videoCount < required) throw new Error(`请在画布连接至少 ${required} 个参考视频。`);
  if (uploadedVideos && uploadedVideos.length !== videoCount) throw new Error('ComfyUI 参考视频上传结果数量不匹配。');
  uploadedVideos?.forEach((name, index) => setInput(workflow, videos[index], name));
  if (h3 && bindings.width && bindings.height) {
    const size = nonemptyString(request.size);
    const explicit = /^(\d+)x(\d+)$/i.exec(size);
    if (!explicit && request.aspect_ratio && request.aspect_ratio !== 'auto' && !H3_SIZES[request.aspect_ratio]) {
      throw new Error('本地 MiniMax H3 画幅比例未配置，请选择工作流支持的比例。');
    }
    const dimensions = explicit ? [Number(explicit[1]), Number(explicit[2])]
      : H3_SIZES[request.aspect_ratio ?? ''] ?? [Number(bindingValue(config, bindings.width)), Number(bindingValue(config, bindings.height))];
    const [width, height] = Object.prototype.hasOwnProperty.call(H3_TIERS, size) && dimensions.every((side) => side > 0 && Number.isFinite(side))
      ? fitH3Preview(dimensions[0], dimensions[1], H3_TIERS[size]) : dimensions;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 32 || height < 32
      || width % 32 !== 0 || height % 32 !== 0 || width * height > 768 * 1344) {
      throw new Error('本地 MiniMax H3 画幅需为 32 的倍数，且总像素不超过 768×1344。');
    }
    if (!explicit && size && !['768P', ...Object.keys(H3_TIERS), 'workflow'].includes(size)) {
      throw new Error('本地 MiniMax H3 支持 384P、480P、576P、640P 或 768P 画幅，不支持图片 1K/2K 档位。');
    }
    setInput(workflow, bindings.width, width);
    setInput(workflow, bindings.height, height);
  } else if (bindings.width || bindings.height) {
    if (video) {
      const pixels = /^(\d+)x(\d+)$/i.exec(request.size ?? '');
      if (pixels) {
        if (bindings.width) setInput(workflow, bindings.width, Number(pixels[1]));
        if (bindings.height) setInput(workflow, bindings.height, Number(pixels[2]));
      }
    } else {
      const geometry = resolveImageOutputGeometry({ aspectRatio: request.aspect_ratio,
        selectedSize: request.extra_params?.resolutionType ?? request.size, defaultTier: '1k' });
      if (!geometry.ok) throw new Error(geometry.error);
      if (geometry.width && bindings.width) setInput(workflow, bindings.width, geometry.width);
      if (geometry.height && bindings.height) setInput(workflow, bindings.height, geometry.height);
    }
  }
  const seconds = request.extra_params?.seconds ?? request.extra_params?.duration;
  if (bindings.duration && seconds !== undefined) {
    const number = Number(seconds);
    if (!Number.isFinite(number) || number <= 0) throw new Error('ComfyUI 时长必须为正数。');
    const frameDuration = h3 && bindings.duration.input === 'length'
      && LOCAL_H3_GEOMETRY_NODE.test(nonemptyString(workflow[bindings.duration.nodeId]?.class_type));
    if (frameDuration && (number < 5 || number > 15)) throw new Error('本地 MiniMax H3 时长范围为 5–15 秒。');
    setInput(workflow, bindings.duration, frameDuration ? Math.ceil((number * 24 - 5) / 17) * 17 + 5 : number);
  }
  if (bindings.resolution && request.size && request.size !== 'workflow') setInput(workflow, bindings.resolution, request.size);
  if (bindings.aspectRatio && request.aspect_ratio && request.aspect_ratio !== 'auto') setInput(workflow, bindings.aspectRatio, request.aspect_ratio);

  const referenceCount = request.reference_images?.length ?? 0;
  if (uploadedNames.length !== referenceCount) throw new Error('ComfyUI 参考图上传结果数量不匹配。');
  uploadedNames.forEach((name, index) => setInput(workflow, bindings.images[index], name));
  if (firstDynamicImage) connectQwenEdit(workflow);
  return { config, workflow };
}

export function validateComfyUIRequest(config: ComfyUIConfig, request: GenerateRequest): void {
  const count = request.reference_images?.length ?? 0;
  prepareComfyUIWorkflow(config, request, Array.from({ length: count }, (_, index) => `reference-${index + 1}.png`));
}


export async function submitComfyUIWorkflow(
  config: ComfyUIConfig,
  request: GenerateRequest,
  transport: ComfyUITransport,
): Promise<{ prompt_id: string }> {
  validateComfyUIRequest(config, request);
  const uploadedNames: string[] = [];
  for (const [index, source] of (request.reference_images ?? []).entries()) {
    if (!/^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(source)) {
      throw new Error('ComfyUI 参考图必须先转换为本地 data URL，不能直接上传远程地址。');
    }
    const mimeType = source.slice(5, source.indexOf(';'));
    const extension = mimeType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
    const response = await transport.multipart('/upload/image', {
      fields: [{ name: 'type', value: 'input' }],
      files: [{ name: 'image', fileName: `canvas-reference-${index + 1}.${extension}`, mimeType, dataUrl: source }],
    });
    uploadedNames.push(uploadedImageName(response));
  }
  const uploadedVideos: string[] = [];
  for (const [index, source] of (request.reference_videos ?? []).entries()) {
    if (!/^data:video\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(source))
      throw new Error('请先将 ComfyUI 参考视频转换为本地 data URL。');
    const { mime, extension } = videoFormat(source);
    const response = await transport.multipart('/upload/image', {
      fields: [{ name: 'type', value: 'input' }],
      files: [{ name: 'image', fileName: `canvas-video-${index + 1}.${extension}`, mimeType: mime, dataUrl: source }],
    });
    uploadedVideos.push(uploadedImageName(response));
  }
  const workflow = prepareComfyUIWorkflow(config, request, uploadedNames, uploadedVideos);
  const parsed = asRecord(await transport.json('/prompt', 'POST', { prompt: workflow }));
  const promptId = nonemptyString(parsed?.prompt_id);
  if (!promptId) {
    const detail = nonemptyString(asRecord(parsed?.error)?.message)
      || nonemptyString(parsed?.error)
      || '响应缺少 prompt_id';
    throw new Error(`ComfyUI 工作流提交失败：${detail}`);
  }
  return { prompt_id: promptId };
}


function findOutputFile(
  outputs: JsonRecord,
  nodeIds: string[],
  mediaType: 'image' | 'video',
): ComfyOutputFile | null {
  const candidates: ComfyOutputFile[] = [];
  for (const nodeId of nodeIds) {
    const nodeOutput = asRecord(outputs[nodeId]);
    if (!nodeOutput) continue;
    const preferredKeys = mediaType === 'image' ? ['images', 'gifs', 'files'] : ['videos', 'gifs', 'files'];
    const keys = [
      ...preferredKeys,
      ...Object.keys(nodeOutput).filter((key) => !preferredKeys.includes(key)),
    ];
    for (const key of keys) {
      const files = nodeOutput[key];
      if (!Array.isArray(files)) continue;
      for (const value of files) {
        const file = outputFile(value, mediaType);
        if (file) candidates.push(file);
      }
    }
  }
  return candidates.find((file) => file.type === 'output') ?? candidates[0] ?? null;
}


export function inspectComfyUIHistory(
  payload: unknown,
  promptId: string,
  config: ComfyUIConfig,
  mediaType: 'image' | 'video',
): { state: 'pending' | 'failed' | 'ready'; file?: ComfyOutputFile; error?: string } {
  const root = asRecord(payload);
  const entry = asRecord(root?.[promptId]) ?? (root?.outputs ? root : null);
  if (!entry) return { state: 'pending' };
  const error = historyError(entry);
  if (error) return { state: 'failed', error };
  const outputs = asRecord(entry.outputs) ?? {};
  const nodeIds = config.outputNodeIds.length > 0
    ? config.outputNodeIds
    : suggestComfyUIOutputNodes(config.workflow);
  const file = findOutputFile(outputs, nodeIds.length > 0 ? nodeIds : Object.keys(outputs), mediaType);
  if (file) return { state: 'ready', file };
  const status = asRecord(entry.status);
  if (status?.completed === true || nonemptyString(status?.status_str).toLowerCase() === 'success') {
    return { state: 'failed', error: `ComfyUI 已完成，但所选输出节点没有 ${mediaType === 'image' ? '图片' : '视频'}文件。` };
  }
  return { state: 'pending' };
}

export async function pollComfyUIWorkflow(
  config: ComfyUIConfig,
  promptId: string,
  mediaType: 'image' | 'video',
  transport: ComfyUITransport,
): Promise<string> {
  const startedAt = Date.now();
  let first = true;
  while (Date.now() - startedAt < config.pollTimeoutMs) {
    if (!first) await new Promise<void>((resolve) => setTimeout(resolve, config.pollIntervalMs));
    first = false;
    const payload = await transport.json(`/history/${encodeURIComponent(promptId)}`, 'GET');
    const result = inspectComfyUIHistory(payload, promptId, config, mediaType);
    if (result.state === 'failed') throw new ComfyUIExecutionError(result.error ?? 'ComfyUI 任务失败。');
    if (result.file) {
      return transport.url('/view', {
        filename: result.file.filename,
        subfolder: result.file.subfolder,
        type: result.file.type,
      });
    }
  }
  throw new Error(`ComfyUI 任务 ${promptId} 仍在运行；可稍后从生成任务恢复查询。`);
}

export async function checkComfyUIConnection(transport: ComfyUITransport): Promise<void> {
  try {
    await transport.json('/system_stats', 'GET');
  } catch (statsError) {
    try {
      await transport.json('/queue', 'GET');
    } catch (queueError) {
      const statsDetail = statsError instanceof Error ? statsError.message : String(statsError);
      const queueDetail = queueError instanceof Error ? queueError.message : String(queueError);
      throw new Error(`ComfyUI 连接检查失败：/system_stats: ${statsDetail}；/queue: ${queueDetail}`);
    }
  }
}
