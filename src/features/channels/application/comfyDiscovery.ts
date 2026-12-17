import { readSavedGraph, ScanProblem, verifyGraph } from './comfySavedGraph';
import { adaptClipStreamContinuation, videoContinuation } from '../adapters/comfyui/videoContinuation';
import { stockVideoUpscale } from '../adapters/comfyui/stockVideoUpscale';
import { asRecord } from '../adapters/comfyui/workflow';
import { detectLoraSlots, inferWorkflowMediaType, listBindingCandidates, type BindingCandidate } from './comfyWorkflowGraph';
import { referenceLimits, referencePlan } from './comfyImageSlots';
import { comfyWorkflowDefinitionSchema, type ComfyUIWorkflowDefinition } from './comfyWorkflows';
import { suggestComfyUIBindings, suggestComfyUIOutputNodes } from '@/features/canvas/infrastructure/comfyuiGateway';

type Graph = ReturnType<typeof readSavedGraph>;
type VideoInput = { id: string; files: string[]; current: string; optional: boolean };
function videoInputs(graph: Graph, info: Record<string, unknown>): VideoInput[] {
  const schema = asRecord(asRecord(info.LoadVideo)?.input);
  const field = asRecord(schema?.required)?.file;
  const options = Array.isArray(field) ? Array.isArray(field[0]) ? field[0] : asRecord(field[1])?.options : [];
  const files = Array.isArray(options) ? options.filter((v): v is string => typeof v === 'string' && !!v) : [];
  return Object.entries(graph).flatMap(([id, node]) => {
    if (node.class_type !== 'LoadVideo' || typeof asRecord(node.inputs)?.file !== 'string') return [];
    const current = String(asRecord(node.inputs)?.file ?? '');
    return [{ id, files, current, optional: removable(graph, id, info) !== undefined }];
  });
}

// Drop only a dedicated video decoder whose consumers explicitly accept zero references.
function removable(graph: Graph, id: string, info: Record<string, unknown>) {
  function consumers(source: string) {
    return Object.entries(graph).flatMap(([key, node]) => Object.entries(asRecord(node.inputs) ?? {})
      .filter(([, value]) => Array.isArray(value) && value[0] === source)
      .map(([input]) => ({ key, input, type: String(node.class_type) })));
  }
  const links = consumers(id);
  if (links.length !== 1 || links[0].type !== 'GetVideoComponents') return;
  const decoder = links[0].key;
  const refs = consumers(decoder);
  if (!refs.length || !refs.every(({ type, input }) => {
    if (!/^ref_(videos|video_audios)\./.test(input)) return false;
    const fields = asRecord(asRecord(info[type])?.input);
    const key = input.split('.')[0];
    const spec = asRecord(fields?.optional)?.[key] ?? asRecord(fields?.required)?.[key];
    return Array.isArray(spec) && spec[0] === 'COMFY_AUTOGROW_V3' && spec[1]?.template?.min === 0;
  })) return;
  return { decoder, refs };
}

function videoOptions(graph: Graph, info: Record<string, unknown>, path: string) {
  const videos = videoInputs(graph, info);
  if (!videos.length) return {};
  const original = structuredClone(graph);
  return {
    videos,
    chooseVideo(id: string, file: string): Candidate {
      const copy = structuredClone(original);
      const video = videos.find(v => v.id === id);
      if (video && (file === '' || video.files.includes(file))) {
        (copy[id].inputs as Record<string, unknown>).file = file;
      } else if (video?.optional && file === ':skip') {
        const branch = removable(copy, id, info)!;
        for (const { key, input } of branch.refs) delete (copy[key].inputs as Record<string, unknown>)[input];
        delete copy[branch.decoder];
        delete copy[id];
      }
      return inspectSavedWorkflow(path, copy, info, true);
    },
  };
}

function classify(raw: unknown, path: string) {
  const root = asRecord(raw);
  const items = Array.isArray(root?.nodes) ? root.nodes : Object.values(root ?? {});
  const types = items.map(n => String(n?.type ?? n?.class_type ?? ''));
  if (types.some(t => /Comparer|ImageCompare/i.test(t))) return 'scanCompare';
  if (/动作迁移|角色替换|SCAIL|Character.Replacement/i.test(path) || types.some(t => /SCAIL/i.test(t))) return 'scanMotion';
  if (types.some(t => /Smart Split|Long Video Manager|VideoCrop|VideoTrim/i.test(t))) return 'scanProcess';
  if (types.some(t => /SaveVideo|VideoCombine|MiniMaxH3|SaveAnimated/i.test(t))) return 'scanVideoGen';
  return undefined;
}

export type Candidate = {
  path: string; reason: string; detail?: string;
  restore?: Candidate; minImages?: number;
  continuationCopy?: boolean; preview?: boolean; category?: string; skippedVideo?: boolean;
  videos?: VideoInput[]; chooseVideo?: (id: string, file: string) => Candidate;
  shared?: boolean; appended?: boolean; prompts?: BindingCandidate[];
  workflow?: ComfyUIWorkflowDefinition;
};

export function inspectSavedWorkflow(path: string, raw: unknown, info: Record<string, unknown>, keepVideoSelection = false): Candidate {
  const category = classify(raw, path);
  try {
    const source = readSavedGraph(raw, info);
    const copy = adaptClipStreamContinuation(source);
    const graph = copy ?? source;
    const outputNodeIds = suggestComfyUIOutputNodes(graph);
    if (!outputNodeIds.length) throw new ScanProblem('scanOutput');
    // A newly discovered video workflow describes inputs, not a particular server clip.
    if (!keepVideoSelection && inferWorkflowMediaType(graph) === 'video') {
      for (const node of Object.values(graph)) {
        const inputs = asRecord(node.inputs);
        if (node.class_type === 'LoadVideo' && inputs && typeof inputs.file === 'string') inputs.file = '';
      }
    }
    const video = videoContinuation(graph) ? {} : videoOptions(graph, info, path);
    const root = asRecord(raw);
    const preview = outputNodeIds.some(id => {
      const old = Array.isArray(root?.nodes) ? root.nodes.find(n => String(n.id) === id)?.type : asRecord(root?.[id])?.class_type;
      return old === 'PreviewImage' && graph[id].class_type === 'SaveImage';
    });
    verifyGraph(graph, info);
    const bindings = suggestComfyUIBindings(graph);

    const inputs = (id: string) => graph[id].inputs as Record<string, unknown>;
    const prompt = bindings.prompt && inputs(bindings.prompt.nodeId)[bindings.prompt.input];
    if (Array.isArray(prompt) && graph[prompt[0]].class_type === 'PrimitiveStringMultiline') {
      bindings.prompt = { nodeId: prompt[0], input: 'value' };
    } else if (typeof prompt !== 'string') bindings.prompt = undefined;
    const upstream = (port: string) => new Set(Object.values(graph).flatMap(node => {
      const link = asRecord(node.inputs)?.[port];
      return Array.isArray(link) ? [String(link[0])] : [];
    }));
    const negative = upstream('negative');
    const positiveIds = upstream('positive');
    if (bindings.prompt && negative.has(bindings.prompt.nodeId) && !positiveIds.has(bindings.prompt.nodeId)) bindings.prompt = undefined;
    const positive = [...positiveIds].filter(id =>
      !negative.has(id) && graph[id].class_type === 'CLIPTextEncode');
    let appended = false;
    let shared = false;
    if (!bindings.prompt && positive.length > 1 && info.PrimitiveStringMultiline
      && positive.every(id => typeof inputs(id).text === 'string' && inputs(id).text === inputs(positive[0]).text)
      && positive.every(id => Object.values(graph).some(node => node.class_type === 'WanSCAILToVideo'
        && (asRecord(node.inputs)?.positive as unknown[])?.[0] === id))) {
      // Parallel SCAIL branches encode the same description with different CLIP chains.
      let id = Object.keys(graph).length + 1;
      while (graph[String(id)]) id++;
      graph[String(id)] = { class_type: 'PrimitiveStringMultiline', inputs: { value: inputs(positive[0]).text } };
      for (const encoder of positive) inputs(encoder).text = [String(id), 0];
      bindings.prompt = { nodeId: String(id), input: 'value' };
      shared = true;
      verifyGraph(graph, info);
    }
    if (!bindings.prompt && positive.length === 1) {
      const encoder = inputs(positive[0]);
      if (typeof encoder.text === 'string') {
        bindings.prompt = { nodeId: positive[0], input: 'text' };
      } else if (Array.isArray(encoder.text) && info.StringConcatenate) {
        // Keep the original tagger, style rules and other upstream text intact.
        let id = Object.keys(graph).length + 1;
        while (graph[String(id)]) id++;
        graph[String(id)] = { class_type: 'StringConcatenate',
          inputs: { string_a: encoder.text, string_b: '', delimiter: ', ' } };
        encoder.text = [String(id), 0];
        bindings.prompt = { nodeId: String(id), input: 'string_b' };
        appended = true;
        verifyGraph(graph, info);
      }
    }
    const prompts = bindings.prompt ? [] : listBindingCandidates(graph).prompt.filter(p =>
      (!positive.length || positive.includes(p.nodeId)) && !negative.has(p.nodeId) && typeof inputs(p.nodeId)[p.input] === 'string' && !/negative|负向|反向/i.test(p.label));
    if (!bindings.prompt && !prompts.length && !stockVideoUpscale(graph)) throw new ScanProblem('scanPrompt');
    if (bindings.duration) {
      const length = inputs(bindings.duration.nodeId)[bindings.duration.input];
      if (Array.isArray(length) && graph[length[0]].class_type === 'ComfyMathExpression') {
        const math = inputs(length[0]);
        const sec = math['values.a'];
        if (Array.isArray(sec) && graph[sec[0]].class_type === 'PrimitiveFloat' && /a\s*\*\s*24/.test(String(math.expression)))
          bindings.duration = { nodeId: sec[0], input: 'value' };
      }
    }

    bindings.images.forEach(({ nodeId, input }) => {
      const schema = asRecord(asRecord(info[String(graph[nodeId].class_type)])?.input);
      const spec = asRecord(schema?.required)?.[input];
      const choices = Array.isArray(spec) && (Array.isArray(spec[0]) ? spec[0] : spec[1]?.options);
      const file = inputs(nodeId)[input];
      if (!file || (Array.isArray(choices) && !choices.includes(file))) {
        inputs(nodeId)[input] = '';
      }
    });
    const loras = detectLoraSlots(graph);
    const limits = referenceLimits(info, graph);
    const maxImages = limits?.images.max ?? 0;
    const mediaType = inferWorkflowMediaType(graph);
    const workflow = comfyWorkflowDefinitionSchema.parse({
      id: crypto.randomUUID(), name: path.replace(/\.json$/i, ''), mediaType,
      config: { workflow: graph, outputNodeIds, sourcePath: path, referenceLimits: limits, bindings: { ...bindings,
        ...(loras.length ? { loras } : {}), ...(maxImages > bindings.images.length ? { maxImages } : {}) } },
    });
    return { path, continuationCopy: Boolean(copy), category: category ?? (mediaType === 'video' ? 'scanVideoGen' : 'scanImageGen'), preview, minImages: referencePlan(workflow.config).images.min, ...video, shared, appended, reason: prompts.length ? 'scanPick' : 'scanReady', workflow, prompts };
  } catch (error) {
    if (error instanceof ScanProblem && error.reason === 'scanOutput' && category)
      return { path, category, reason: category === 'scanCompare' ? 'scanCompareOnly' : 'scanToolOutput' };
    return error instanceof ScanProblem ? { path, category, reason: error.reason, detail: error.detail } : { path, reason: 'scanInvalid' };
  }
}

export async function scanWorkflows(get: (path: string) => Promise<unknown>, saved: ComfyUIWorkflowDefinition[], signal: AbortSignal) {
  const list = await get('/userdata?dir=workflows&recurse=true');
  if (!Array.isArray(list)) throw new ScanProblem('scanFailed');
  const paths = [...new Set(list.filter((path): path is string => typeof path === 'string')
    .map(path => path.replace(/\\/g, '/')).filter(path => /\.json$/i.test(path) && !path.split('/').some(part => !part || part.startsWith('.') || /[:\x00]/.test(part))))];
  if (!paths.length) return [];
  const info = asRecord(await get('/object_info'));
  if (!info) throw new ScanProblem('scanFailed');
  const existing = new Set(saved.flatMap(item => [item.name.toLowerCase() + '.json', String(item.config.sourcePath ?? '').toLowerCase()]));
  const results: Candidate[] = [];
  for (const path of paths) {
    signal.throwIfAborted();
    if (existing.has(path.toLowerCase())) {
      const match = saved.find(w => [w.name + '.json', w.config.sourcePath].some(n => String(n).toLowerCase() === path.toLowerCase()));
      results.push({ path, reason: 'scanExisting', category: classify(match?.config.workflow, path) ?? (match?.mediaType === 'video' ? 'scanVideoGen' : 'scanImageGen') });
      continue;
    }
    try {
      const raw = await get('/userdata/' + encodeURIComponent('workflows/' + path));
      results.push(inspectSavedWorkflow(path, raw, info));
    } catch { results.push({ path, reason: 'scanRead' }); }
  }
  return results;
}
