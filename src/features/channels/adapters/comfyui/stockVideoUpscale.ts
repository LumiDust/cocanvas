import { asRecord, safeKey } from './workflow';

export const STOCK_VIDEO_UPSCALE_MODEL = '4xUltrasharp_4xUltrasharpV10.pt';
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
  if (!matches('LoadVideo', { file: '' }) ||
      !matches('GetVideoComponents', { video: link('LoadVideo') }) ||
      !matches('UpscaleModelLoader', { model_name: STOCK_VIDEO_UPSCALE_MODEL }) ||
      !matches('ImageUpscaleWithModel', { image: link('GetVideoComponents'), upscale_model: link('UpscaleModelLoader') }) ||
      !matches('CreateVideo', { images: link('ImageUpscaleWithModel'), audio: link('GetVideoComponents', 1), fps: link('GetVideoComponents', 2) }) ||
      !matches('SaveVideo', { video: link('CreateVideo'), filename_prefix: 'CoCanvas/video-upscale', format: 'mp4', 'format.codec': 'auto' }))
    return null;
  return { input: nodes.get('LoadVideo')!.id, output: nodes.get('SaveVideo')!.id };
}
