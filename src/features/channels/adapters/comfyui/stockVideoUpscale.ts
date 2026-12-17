import { asRecord, safeKey } from './workflow';

import template from './templates/stock-video-upscale-api.json';

export const STOCK_VIDEO_UPSCALE_MODEL = template['3'].inputs.model_name;

/** The starter uses UltraSharp. Other locally installed model files can use the same
 * six-node topology without weakening the promptless-equivalence check. */
export function makeVideoUpscaleTemplate(model: string = STOCK_VIDEO_UPSCALE_MODEL) {
  const graph = structuredClone(template);
  graph['3'].inputs.model_name = model.trim();
  if (!stockVideoUpscale(graph)) throw new Error('请选择有效的本地超分模型文件。');
  return { workflow: graph, bindings: { images: [] }, outputNodeIds: ['6'] };
}
const types = ['LoadVideo', 'GetVideoComponents', 'UpscaleModelLoader', 'ImageUpscaleWithModel', 'CreateVideo', 'SaveVideo'] as const;
type StockType = typeof types[number];

export interface StockVideoUpscale {
  input: string;
  output: string;
}

function exactInputs(node: Record<string, unknown>, expected: Record<string, unknown>) {
  return Object.keys(node).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, value]) => {
      const actual = node[key];
      return Array.isArray(value) ? Array.isArray(actual) && actual.length === 2 &&
        actual[0] === value[0] && actual[1] === value[1] : actual === value;
    });
}

/**
 * Promptless permission is derived from the complete stock pixel-upscale graph,
 * not a title, user flag, lack of encoders, or broad set of "safe" nodes.
 * The placeholder must be empty: only one video connected on this canvas may fill it.
 */
export function stockVideoUpscale(raw: unknown): StockVideoUpscale | null {
  const graph = asRecord(raw);
  if (!graph || Object.keys(graph).length !== types.length) return null;
  const nodes = new Map<StockType, { id: string; inputs: Record<string, unknown> }>();
  for (const [id, rawNode] of Object.entries(graph)) {
    const node = asRecord(rawNode);
    const type = node?.class_type as StockType;
    const inputs = asRecord(node?.inputs);
    if (!safeKey(id) || !types.includes(type) || !inputs || nodes.has(type)) return null;
    nodes.set(type, { id, inputs });
  }
  const link = (type: StockType, output = 0) => [nodes.get(type)!.id, output];
  const matches = (type: StockType, expected: Record<string, unknown>) =>
    exactInputs(nodes.get(type)!.inputs, expected);
  const model = nodes.get('UpscaleModelLoader')!.inputs.model_name;
  const prefix = nodes.get('SaveVideo')!.inputs.filename_prefix;
  const relative = (path: unknown): path is string => typeof path === 'string' && path.length < 240 &&
    path.split(/[\\/]/).every(part => /^[\p{L}\p{N}_ -][\p{L}\p{N}_ .()-]*$/u.test(part) && part === part.trim() && !part.endsWith('.'));
  if (!relative(model) || !/\.(pt|pth|safetensors|ckpt)$/i.test(model) || !relative(prefix) ||
      !matches('LoadVideo', { file: '' }) ||
      !matches('GetVideoComponents', { video: link('LoadVideo') }) ||
      !matches('UpscaleModelLoader', { model_name: model }) ||
      !matches('ImageUpscaleWithModel', { image: link('GetVideoComponents'), upscale_model: link('UpscaleModelLoader') }) ||
      !matches('CreateVideo', { images: link('ImageUpscaleWithModel'), audio: link('GetVideoComponents', 1), fps: link('GetVideoComponents', 2) }) ||
      !matches('SaveVideo', { video: link('CreateVideo'), filename_prefix: prefix, format: 'mp4', 'format.codec': 'auto' }))
    return null;
  return { input: nodes.get('LoadVideo')!.id, output: nodes.get('SaveVideo')!.id };
}
