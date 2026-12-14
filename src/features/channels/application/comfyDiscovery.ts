import { readSavedGraph, ScanProblem, verifyGraph } from './comfySavedGraph';
import { asRecord } from '../adapters/comfyui/workflow';
import { detectLoraSlots, inferWorkflowMediaType, listBindingCandidates, type BindingCandidate } from './comfyWorkflowGraph';
import { imageSlotCapacity } from './comfyImageSlots';
import { comfyWorkflowDefinitionSchema, type ComfyUIWorkflowDefinition } from './comfyWorkflows';
import { suggestComfyUIBindings, suggestComfyUIOutputNodes } from '@/features/canvas/infrastructure/comfyuiGateway';

export type Candidate = {
  path: string; reason: string; detail?: string;
  appended?: boolean; prompts?: BindingCandidate[];
  workflow?: ComfyUIWorkflowDefinition;
};

export function inspectSavedWorkflow(path: string, raw: unknown, info: Record<string, unknown>): Candidate {
  try {
    const graph = readSavedGraph(raw, info);
    const outputNodeIds = suggestComfyUIOutputNodes(graph);
    if (!outputNodeIds.length) throw new ScanProblem('scanOutput');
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
    if (bindings.prompt && negative.has(bindings.prompt.nodeId)) bindings.prompt = undefined;
    const positive = [...upstream('positive')].filter(id =>
      !negative.has(id) && graph[id].class_type === 'CLIPTextEncode');
    let appended = false;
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
      !negative.has(p.nodeId) && typeof inputs(p.nodeId)[p.input] === 'string' && !/negative|负向|反向/i.test(p.label));
    if (!bindings.prompt && !prompts.length) throw new ScanProblem('scanPrompt');
    if (bindings.duration) {
      const length = inputs(bindings.duration.nodeId)[bindings.duration.input];
      if (Array.isArray(length) && graph[length[0]].class_type === 'ComfyMathExpression') {
        const math = inputs(length[0]);
        const sec = math['values.a'];
        if (Array.isArray(sec) && graph[sec[0]].class_type === 'PrimitiveFloat' && /a\s*\*\s*24/.test(String(math.expression)))
          bindings.duration = { nodeId: sec[0], input: 'value' };
      }
    }
    const loras = detectLoraSlots(graph);
    const maxImages = bindings.images.length ? imageSlotCapacity(info, graph) : 0;
    const mediaType = inferWorkflowMediaType(graph);
    const workflow = comfyWorkflowDefinitionSchema.parse({
      id: crypto.randomUUID(), name: path.replace(/\.json$/i, ''), mediaType,
      config: { workflow: graph, outputNodeIds, sourcePath: path, bindings: { ...bindings,
        ...(loras.length ? { loras } : {}), ...(maxImages > bindings.images.length ? { maxImages } : {}) } },
    });
    return { path, appended, reason: prompts.length ? 'scanPick' : 'scanReady', workflow, prompts };
  } catch (error) {
    return error instanceof ScanProblem ? { path, reason: error.reason, detail: error.detail } : { path, reason: 'scanInvalid' };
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
      results.push({ path, reason: 'scanExisting' });
      continue;
    }
    try {
      const raw = await get('/userdata/' + encodeURIComponent('workflows/' + path));
      results.push(inspectSavedWorkflow(path, raw, info));
    } catch { results.push({ path, reason: 'scanRead' }); }
  }
  return results;
}
