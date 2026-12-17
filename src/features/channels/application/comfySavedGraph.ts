import { asRecord, cloneWorkflow, safeKey, type ComfyUIWorkflow } from '../adapters/comfyui/workflow';

type Port = { name: string; type?: string; link?: number | null; widget?: unknown };
type Node = { widgets_values_named?: Record<string, unknown>; overrides?: Record<string, unknown>; title?: string; id: number; type: string; inputs?: Port[]; mode?: number; widgets_values?: unknown[] };
type Edge = [number, number, number, number, number, string];
type Schema = Record<string, [unknown, Record<string, unknown>?]>;
export class ScanProblem extends Error {
  constructor(readonly reason: string, readonly detail = '') { super(reason + ' ' + detail); }
}

function schemaOf(info: Record<string, unknown>, type: string) {
  const input = asRecord(asRecord(info[type])?.input);
  if (!input) throw new ScanProblem('scanNode', type);
  const required = (asRecord(input.required) ?? {}) as Schema;
  const fields: Schema = { ...required, ...asRecord(input.optional) } as Schema;
  return { fields, required };
}

function checkValue(node: string, key: string, value: unknown, schema: Schema) {
  if (node === 'LoadVideo' && key === 'file' && value === '') return; // Filled from a canvas video before submission.
  const [type, opts] = schema[key] ?? [];
  const list = Array.isArray(type) ? type : type === 'COMBO' ? opts?.options : null;
  if (Array.isArray(list) && list.length && !list.includes(value) && key !== 'image') {
    throw new ScanProblem('scanValue', node + '.' + key + ' · ' + String(value).slice(0, 100));
  }
  if ((type === 'INT' && !Number.isInteger(value)) || (type === 'FLOAT' && typeof value !== 'number')
    || (type === 'BOOLEAN' && typeof value !== 'boolean') || (type === 'STRING' && typeof value !== 'string'))
    throw new ScanProblem('scanWidget', node + '.' + key);
}

export function verifyGraph(graph: ComfyUIWorkflow, info: Record<string, unknown>) {
  for (const node of Object.values(graph)) {
    const type = String(node.class_type);
    const { required, fields } = schemaOf(info, type);
    const inputs = node.inputs as Record<string, unknown>;
    for (const [key, [kind]] of Object.entries(required)) {
      if (kind === 'COMFY_AUTOGROW_V3' && Number(asRecord(required[key][1]?.template)?.min ?? 0) === 0) continue;
      if (!(key in inputs) && !(kind === 'COMFY_AUTOGROW_V3' && Object.keys(inputs).some(name => name.startsWith(key + '.'))))
        throw new ScanProblem('scanWidget', type + '.' + key);
    }
    for (const [key, value] of Object.entries(inputs)) {
      if (Array.isArray(value)) {
        if (value.length !== 2 || !Object.hasOwnProperty.call(graph, String(value[0])) || !Number.isInteger(value[1]))
          throw new ScanProblem('scanLink', type + '.' + key);
      } else checkValue(type, key, value, fields);
    }
  }
}

type Definition = {
  id: string; nodes: Node[]; inputs: Port[];
  links: { id: number; origin_id: number; origin_slot: number; target_id: number; target_slot: number; type: string }[];
};

// Give every instance its own IDs. Use the instance port name because hidden
// widget inputs can make its slot indices differ from the definition's.
function expand(root: Record<string, unknown>) {
  const definitions = asRecord(root.definitions)?.subgraphs;
  const nodes = structuredClone(root.nodes as Node[]);
  const edges = new Map((root.links as Edge[]).map(edge => [edge[0], [...edge] as Edge]));
  if (Array.isArray(definitions) && definitions.length) {
    const defs = new Map((definitions as Definition[]).map(d => [d.id, d]));
    if (definitions.some(d => typeof d?.id !== 'string')) throw new ScanProblem('scanSubgraph');
    let id = nodes.reduce((max, n) => Math.max(max, n.id), 0);
    let link = Array.from(edges.keys()).reduce((max, k) => Math.max(max, k), 0);
    const ancestry = new Map<number, string[]>();
    for (const group of nodes) {
      const def = defs.get(group.type);
      if (!def || group.mode === 2 || group.mode === 4) continue;
      const parents = ancestry.get(group.id) ?? [];
      if (parents.includes(group.type) || parents.length >= 16 || nodes.length + def.nodes.length > 10000)
        throw new ScanProblem('scanSubgraph');
      const children = new Map<number, Node>();
      for (const child of structuredClone(def.nodes)) {
        children.set(child.id, child);
        child.id = ++id;
        ancestry.set(id, [...parents, group.type]);
        nodes.push(child);
      }
      const named = { ...group.widgets_values_named, ...group.overrides };
      if (group.widgets_values?.length && !Object.keys(named).length) {
        const widgets = def.inputs.filter(p => p.widget || group.inputs?.find(i => i.name === p.name)?.widget);
        if (widgets.length !== group.widgets_values.length) throw new ScanProblem('scanSubgraph');
        widgets.forEach((p, i) => { named[p.name] = group.widgets_values![i]; });
      }
      const outputs = new Map<number, [number, number]>();
      for (const wire of def.links) {
        const input = wire.origin_id === -10 ? def.inputs[wire.origin_slot] : undefined;
        const outer = input && group.inputs?.find(p => p.name === input.name);
        const edge = outer?.link != null ? edges.get(outer.link) : undefined;
        const source = children.get(wire.origin_id);
        const from: [number, number] | undefined = source ? [source.id, wire.origin_slot] : edge ? [edge[1], edge[2]] : undefined;
        if (wire.target_id === -20) {
          if (from) outputs.set(wire.target_slot, from);
          continue;
        }
        const child = children.get(wire.target_id);
        const port = child?.inputs?.find(p => p.link === wire.id);
        if (!child || !port) throw new ScanProblem('scanSubgraph');
        if (from) {
          port.link = ++link;
          edges.set(link, [link, ...from, child.id, wire.target_slot, wire.type]);
        } else if (input && outer?.link == null) {
          port.link = null;
          if (Object.prototype.hasOwnProperty.call(named, input.name) && safeKey(port.name))
            child.overrides = { ...child.overrides, [port.name]: named[input.name] };
        } else throw new ScanProblem('scanSubgraph');
      }
      for (const edge of edges.values()) {
        if (edge[1] !== group.id) continue;
        const target = outputs.get(edge[2]);
        if (target) [edge[1], edge[2]] = target;
      }
    }
  }
  return { nodes: new Map(nodes.map(n => [n.id, n])), edges };
}

// Only convert the active ancestors of file outputs. A UI node's widget order
// takes precedence over the server schema; older files only have the latter.
export function readSavedGraph(raw: unknown, info: Record<string, unknown>): ComfyUIWorkflow {
  const root = asRecord(raw);
  if (!Array.isArray(root?.nodes)) {
    const graph = cloneWorkflow(raw);
    const previews = Object.values(graph).filter(n => n.class_type === 'PreviewImage');
    if (previews.length === 1 && info.SaveImage && !Object.values(graph).some(n => /^(Save|VideoCombine|VHS_VideoCombine)/.test(String(n.class_type)))) {
      previews[0].class_type = 'SaveImage';
      previews[0].inputs = { ...asRecord(previews[0].inputs), filename_prefix: 'CoCanvas' };
    }
    return graph;
  }
  if (!Array.isArray(root.links)) throw new ScanProblem('scanLink');
  const { nodes, edges } = expand(root);
  let nextId = Array.from(nodes.keys()).reduce((max, id) => Math.max(max, id), 0);
  const graph: ComfyUIWorkflow = {};
  const visiting = new Set<number>();
  // A fully bypassed string branch leaves its destination widget at its saved value.
  function disconnected(port: Port, seen = new Set<number>()): boolean {
    const edge = port.link != null && edges.get(port.link);
    const node = edge && nodes.get(edge[1]);
    if (!node || node.mode !== 4 || seen.has(node.id)) return false;
    seen.add(node.id);
    const matching = node.inputs?.filter(p => p.link != null && p.type === edge[5]) ?? [];
    return !matching.length || (matching.length === 1 && disconnected(matching[0], seen));
  }
  function follow(port: Port): [string, number] {
    const edge = edges.get(port.link!);
    const source = edge && nodes.get(edge[1]);
    if (!edge || !source || visiting.has(source.id)) throw new ScanProblem('scanLink', port.name);
    if (source.mode === 4 || source.type === 'Reroute') {
      const matches = source.inputs?.filter(p => p.link != null && (source.type === 'Reroute' || p.type === edge[5]));
      if (matches?.length !== 1) throw new ScanProblem('scanLink', source.type);
      visiting.add(source.id);
      const target = follow(matches[0]);
      visiting.delete(source.id);
      return target;
    }
    if (source.type === 'GetNode') {
      const name = source.widgets_values?.[0];
      const setters = [...nodes.values()].filter(n => !n.mode && n.type === 'SetNode' && n.widgets_values?.[0] === name);
      const input = setters[0]?.inputs?.[0];
      if (!name || setters.length !== 1 || input?.link == null) throw new ScanProblem('scanLink', source.type);
      visiting.add(source.id);
      const target = follow(input);
      visiting.delete(source.id);
      return target;
    }
    if (source.type === 'Power Lora Loader (rgthree)') {
      const rows = source.widgets_values?.map(asRecord).filter(row => row?.on === true) ?? [];
      if (!rows.length) {
        const pass = source.inputs?.find(p => p.name === (edge[2] === 0 ? 'model' : 'clip'));
        if (pass?.link == null) throw new ScanProblem('scanLink', source.type);
        visiting.add(source.id);
        const target = follow(pass);
        visiting.delete(source.id);
        return target;
      }
      if (!graph[String(source.id)]) {
        visiting.add(source.id);
        const incoming = (key: string) => {
          const port = source.inputs?.find(p => p.name === key);
          return port?.link != null ? follow(port) : undefined;
        };
        let model = incoming('model');
        let clip = incoming('clip');
        if (!model) throw new ScanProblem('scanLink', source.type);
        for (const [index, row] of rows.entries()) {
          if (typeof row?.lora !== 'string' || typeof row.strength !== 'number')
            throw new ScanProblem('scanWidget', source.type);
          const id = String(index === rows.length - 1 ? source.id : ++nextId);
          graph[id] = { class_type: clip ? 'LoraLoader' : 'LoraLoaderModelOnly', inputs: {
            model, lora_name: row.lora, strength_model: row.strength,
            ...(clip ? { clip, strength_clip: row.strengthTwo ?? row.strength } : {}),
          } };
          model = [id, 0];
          if (clip) clip = [id, 1];
        }
        visiting.delete(source.id);
      }
      if (edge[2] === 1 && graph[String(source.id)].class_type !== 'LoraLoader') throw new ScanProblem('scanLink', source.type);
      return [String(source.id), edge[2]];
    }
    if (source.type === 'ComfySwitchNode') {
      const port = source.inputs?.find(input => input.name === 'switch');
      const control = port?.link != null ? nodes.get(edges.get(port.link)?.[1] ?? -1) : undefined;
      const enabled = control?.type === 'PrimitiveBoolean' ? control.widgets_values?.[0] : port?.link == null ? source.overrides?.switch ?? source.widgets_values?.[0] : undefined;
      const branch = source.inputs?.find(p => p.name === (enabled ? 'on_true' : 'on_false'));
      if (typeof enabled === 'boolean' && branch?.link != null) {
        visiting.add(source.id);
        const target = follow(branch);
        visiting.delete(source.id);
        return target;
      }
    }
    visit(source);
    return [String(source.id), edge[2]];
  }
  function visit(node: Node) {
    const id = String(node.id);
    if (!Number.isSafeInteger(node.id) || node.mode === 2) throw new ScanProblem('scanLink', id);
    if (graph[id]) return;
    visiting.add(node.id);
    if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(node.type)) throw new ScanProblem('scanSubgraph');
    const { fields } = schemaOf(info, node.type);
    const inputs: Record<string, unknown> = {};
    const ports = node.inputs ?? [];
    const widgets = ports.filter(p => p.widget).map(p => p.name);
    const keys = widgets.length && widgets.length >= (node.widgets_values?.length ?? 0) ? widgets : Object.keys(fields).filter(key => {
      const [kind, opts] = fields[key];
      return !opts?.forceInput && (Array.isArray(kind) || ['INT','FLOAT','STRING','BOOLEAN','COMBO','COMFY_DYNAMICCOMBO_V3'].includes(String(kind)));
    });
    const saved = node.widgets_values ?? [];
    const named = /^(VideoCombineV2|VHS_VideoCombine)$/.test(node.type) && asRecord(saved);
    if (named) {
      for (const [key, value] of Object.entries(named)) {
        if (safeKey(key) && ['boolean', 'string', 'number'].includes(typeof value)) inputs[key] = value;
      }
    }
    const values = named ? [] : saved;
    if (!Array.isArray(values)) throw new ScanProblem('scanWidget', node.type);
    let pos = 0;
    for (const [index, key] of keys.entries()) {
      if (!safeKey(key)) throw new ScanProblem('scanWidget', node.type);
      const value = values[pos++];
      if (value != null && key !== 'upload') inputs[key] = value;
      if (value != null && fields[key]?.[0] === 'COMFY_DYNAMICCOMBO_V3') {
        const options = fields[key][1]?.options;
        const selected = Array.isArray(options) && options.find(item => item.key === value);
        if (!selected) throw new ScanProblem('scanValue', node.type + '.' + key);
        const nested = { ...selected.inputs?.required, ...selected.inputs?.optional };
        const extra: string[] = [];
        for (const [child, spec] of Object.entries(nested)) {
          const name = key + '.' + child;
          fields[name] = spec as Schema[string];
          const [kind, opts] = fields[name];
          if (node.type === 'SaveVideo' && key === 'format' && child === 'codec' && values.length === 3) continue;
          if (!keys.includes(name) && !opts?.forceInput && (Array.isArray(kind) || ['INT','FLOAT','STRING','BOOLEAN','COMBO','COMFY_DYNAMICCOMBO_V3'].includes(String(kind)))) extra.push(name);
        }
        keys.splice(index + 1, 0, ...extra);
      }
      if (typeof value === 'number' && ['fixed','increment','decrement','randomize'].includes(String(values[pos]))
        && /^(seed|noise_seed|value)$/.test(key)) pos++;
    }
    if (values.length > pos && !values.slice(pos).every(v => v === '') && !['ModelPreviewOverrideKJ','LoadImage','LoadVideo','StringFunction|pysssss','Seed (rgthree)','WeiLinPromptUI','JoinStringMulti','WD14Tagger|pysssss'].includes(node.type))
      throw new ScanProblem('scanWidget', node.type);
    Object.assign(inputs, node.overrides);
    if (node.type === 'Seed (rgthree)' && Number(inputs.seed) < 0)
      inputs.seed = crypto.getRandomValues(new Uint32Array(1))[0];
    for (const port of ports) {
      if (!safeKey(port.name)) throw new ScanProblem('scanLink', node.type);
      if (port.link != null) {
        if (port.widget && port.name in inputs && disconnected(port)) continue;
        const target = follow(port);
        const parent = graph[target[0]];
        if (node.type === 'BasicScheduler' && port.name === 'steps' && parent.class_type === 'PrimitiveInt') {
          inputs.steps = asRecord(parent.inputs)?.value;
        } else inputs[port.name] = target;
      }
    }
    graph[id] = { class_type: node.type, inputs, ...(node.title ? { _meta: { title: node.title } } : {}) };
    visiting.delete(node.id);
  }
  for (const node of nodes.values()) {
    if (!node.mode && /^(SaveImage|SaveImageAdvanced|SaveVideo|VideoCombineV2|VHS_VideoCombine|SaveAnimatedWEBP|SaveAnimatedPNG)$/i.test(node.type)) visit(node);
  }
  if (!Object.keys(graph).length) {
    const previews = Array.from(nodes.values()).filter(n => !n.mode && n.type === 'PreviewImage');
    if (previews.length === 1 && info.SaveImage) {
      visit({ ...previews[0], type: 'SaveImage', widgets_values: [], overrides: { filename_prefix: 'CoCanvas' } });
    } else throw new ScanProblem('scanOutput');
  }
  return cloneWorkflow(graph);
}
