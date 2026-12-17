import { asRecord, cloneWorkflow, nodeInputs, safeKey, type ComfyUIWorkflow } from './workflow';

const CONTEXT = 'MiniMaxH3MotionContextClipStream';
const TRIM = 'MiniMaxH3MotionContextTrimClipStream';
const ENCODER = 'MiniMaxH3ReferenceToVideo';
const SPECIAL_INPUT = /^(MiniMaxClipBin.*|H3 (Segment Picker|Image Reference Loader|Audio Reference Loader))$/;

function ids(graph: ComfyUIWorkflow, type: string) {
  return Object.keys(graph).filter(id => graph[id].class_type === type);
}

function from(graph: ComfyUIWorkflow, link: unknown, type: string, slot = 0): string | undefined {
  return Array.isArray(link) && link.length === 2 && typeof link[0] === 'string'
    && safeKey(link[0]) && link[1] === slot && graph[link[0]]?.class_type === type ? link[0] : undefined;
}

/** Only follow upstream data links. Unrelated output branches never enter a converted job. */
function upstream(graph: ComfyUIWorkflow, root: string) {
  const visited = new Set<string>();
  const pending = [root];
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    const inputs = asRecord(graph[id]?.inputs);
    if (!inputs) return new Set<string>();
    visited.add(id);
    for (const link of Object.values(inputs)) {
      if (!Array.isArray(link)) continue;
      if (link.length !== 2 || typeof link[0] !== 'string' || !safeKey(link[0]) || !Number.isInteger(link[1])) return new Set<string>();
      pending.push(link[0]);
    }
  }
  return visited;
}

/**
 * The source is a decoded clip, never a latent or a reference-only video.
 * The selected SaveVideo must consume BOTH trimmed outputs from this motion chain.
 * Infer the capability from data flow, not filenames, node numbers, or a UI flag.
 */
export function videoContinuation(graph: ComfyUIWorkflow) {
  const contexts = ids(graph, CONTEXT);
  const [load, secondLoad] = ids(graph, 'LoadVideo');
  const [save, secondSave] = ids(graph, 'SaveVideo');
  if (!load || secondLoad || !save || secondSave || !contexts.length ||
    nodeInputs(graph, load).file !== '' || Object.values(graph).some(n => SPECIAL_INPUT.test(String(n.class_type)))) return;
  const create = from(graph, nodeInputs(graph, save).video, 'CreateVideo');
  if (!create) return;
  const mux = nodeInputs(graph, create);
  const trim = from(graph, mux.images, TRIM);
  if (!trim || mux.fps !== 24 || from(graph, mux.audio, TRIM, 1) !== trim) return;
  const fields = nodeInputs(graph, trim);
  const last = from(graph, fields.trim_frames, CONTEXT, 1);
  const decode = from(graph, fields.images, 'VAEDecode');
  const audio = from(graph, fields.audio, 'VAEDecodeAudio');
  if (!last || !decode || !audio || fields.fps !== 24 || fields.match_tail !== true || fields.frames_cap !== 0) return;
  const sampler = from(graph, nodeInputs(graph, decode).samples, 'SamplerCustomAdvanced');
  if (!sampler || from(graph, nodeInputs(graph, audio).samples, 'SamplerCustomAdvanced') !== sampler) return;
  if (upstream(graph, save).size !== Object.keys(graph).length) return;
  // trim_frames by itself is not proof that denoising used the context.
  // Verify the active guider, including both sides of the two-pass reconcile.
  const condition = (id: string) => {
    const guider = from(graph, nodeInputs(graph, id).guider, 'BasicGuider');
    return guider ? nodeInputs(graph, guider).conditioning : undefined;
  };
  const link = condition(sampler);
  const merge = from(graph, link, 'MiniMaxH3TwoPassLatentReconcileT8Advanced', 1);
  if (merge) {
    const fields = nodeInputs(graph, merge);
    if (contexts.length !== 2 || from(graph, fields.positive, CONTEXT) !== last ||
      from(graph, nodeInputs(graph, sampler).latent_image, 'MiniMaxH3TwoPassLatentReconcileT8Advanced') !== merge) return;
    const concat = from(graph, fields.learned_latent, 'LTXVConcatAVLatent');
    const upscale = concat && from(graph, nodeInputs(graph, concat).video_latent, 'MinimaxH3LatentUpscaler3D');
    const split = upscale && from(graph, nodeInputs(graph, upscale).latent, 'LTXVSeparateAVLatent');
    const first = split && from(graph, nodeInputs(graph, split).av_latent, 'SamplerCustomAdvanced', 1);
    if (!first || from(graph, condition(first), CONTEXT) !== contexts.find(id => id !== last)) return;
  } else if (contexts.length !== 1 || from(graph, link, CONTEXT) !== last) return;
  let prompt: string | undefined;
  for (const id of contexts) {
    const context = nodeInputs(graph, id);
    const decoder = from(graph, context.context_frames, 'GetVideoComponents');
    const encoder = from(graph, context.conditioning, ENCODER);
    if (!decoder || !encoder || !context.vae || !context.latent || context.context_latent !== undefined ||
      context.context_length !== nodeInputs(graph, last).context_length ||
      from(graph, nodeInputs(graph, decoder).video, 'LoadVideo') !== load ||
      from(graph, context.context_audio, 'GetVideoComponents', 1) !== decoder ||
      context.enable_audio_context !== true || !context.audio_vae ||
      !['5', '22', '39', '56'].includes(String(context.context_length))) return;
    const source = from(graph, nodeInputs(graph, encoder).prompt, 'PrimitiveStringMultiline');
    if (!source || (prompt && source !== prompt) || nodeInputs(graph, source).value !== '') return;
    prompt = source;
  }
  if (!prompt) return;
  return { input: load, prompt: { nodeId: prompt, input: 'value' }, output: save };
}

/**
 * Convert the two-pass ClipStream + segment-manager layout into an independent,
 * canvas-driven continuation copy. Never edit a saved graph or its ClipBin.
 * Both passes read the same tail. Remove the old reference segment, project
 * pickers and saved prompt entirely; retain the sampler/model/LoRA topology.
 */
export function adaptClipStreamContinuation(source: ComfyUIWorkflow) {
  if (ids(source, 'MiniMaxClipBinDualPicker').length !== 1 ||
      ids(source, 'H3 Segment Picker').length !== 1 ||
      ids(source, CONTEXT).length !== 2 || ids(source, ENCODER).length !== 2 ||
      ids(source, 'MinimaxH3LatentUpscaler3D').length !== 1) return;
  const graph = cloneWorkflow(source);
  const trims = ids(graph, TRIM).filter(id => {
    const fields = nodeInputs(graph, id);
    return from(graph, fields.audio, 'VAEDecodeAudio') && from(graph, fields.images, 'VAEDecode') &&
      from(graph, fields.trim_frames, CONTEXT, 1);
  });
  if (trims.length !== 1) return;
  const trim = trims[0];
  const encoders = ids(graph, ENCODER);
  const join = from(graph, nodeInputs(graph, encoders[0]).prompt, 'StringConcatenate');
  if (!join || from(graph, nodeInputs(graph, encoders[1]).prompt, 'StringConcatenate') !== join) return;
  const prompt = from(graph, nodeInputs(graph, join).string_a, 'PrimitiveStringMultiline');
  if (!prompt) return;
  const add = (class_type: string, inputs: Record<string, unknown>) => {
    let next = Object.keys(graph).length + 1;
    while (graph[String(next)]) next++;
    const id = String(next);
    graph[id] = { class_type, inputs };
    return id;
  };
  const decoder = add('GetVideoComponents', { video: [add('LoadVideo', { file: '' }), 0] });
  graph[prompt].inputs = { value: '' };
  for (const id of encoders) {
    const fields = nodeInputs(graph, id);
    for (const key of Object.keys(fields)) if (/^ref_(images|videos|video_audios|audios)(\.|$)/.test(key)) delete fields[key];
    fields.prompt = [prompt, 0];
    fields.length = 124; // H3 24 fps grid: 5 + 7 × 17, including the overlap.
  }
  for (const id of ids(graph, CONTEXT)) {
    const fields = nodeInputs(graph, id);
    if (!fields.context_latent || !fields.audio_vae || !from(graph, fields.conditioning, ENCODER)) return;
    delete fields.context_latent;
    Object.assign(fields, { context_frames: [decoder, 0], context_audio: [decoder, 1],
      enable_audio_context: true, context_length: '22', audio_context_length: 18 });
  }
  Object.assign(nodeInputs(graph, trim), { fps: 24, match_tail: true, frames_cap: 0 });
  const create = add('CreateVideo', { images: [trim, 0], audio: [trim, 1], fps: 24 });
  const save = add('SaveVideo', { video: [create, 0], filename_prefix: 'CoCanvas/continuation', format: 'mp4', 'format.codec': 'auto' });
  const keep = upstream(graph, save);
  for (const [id, node] of Object.entries(graph)) {
    if (!keep.has(id)) { delete graph[id]; continue; }
    graph[id] = { class_type: node.class_type, inputs: node.inputs };
  }
  if (!videoContinuation(graph)) return;
  return graph;
}
