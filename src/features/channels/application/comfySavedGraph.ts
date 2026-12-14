import { asRecord, cloneWorkflow, safeKey, type ComfyUIWorkflow } from '../adapters/comfyui/workflow';

type Port = { name: string; type?: string; link?: number | null; widget?: unknown };
type Node = { title?: string; id: number; type: string; inputs?: Port[]; mode?: number; widgets_values?: unknown[] };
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

// Only convert the active ancestors of file outputs. A UI node's widget order
// takes precedence over the server schema; older files only have the latter.
export function readSavedGraph(raw: unknown, info: Record<string, unknown>): ComfyUIWorkflow {
  const root = asRecord(raw);
  if (!Array.isArray(root?.nodes)) return cloneWorkflow(raw);
  if (!Array.isArray(root.links)) throw new ScanProblem('scanLink');
  if (Array.isArray(asRecord(root.definitions)?.subgraphs) && (asRecord(root.definitions)?.subgraphs as unknown[]).length)
    throw new ScanProblem('scanSubgraph');
  const nodes = new Map((root.nodes as Node[]).map(node => [node.id, node]));
  const edges = new Map((root.links as Edge[]).map(edge => [edge[0], edge]));
  const graph: ComfyUIWorkflow = {};
  const visiting = new Set<number>();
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
    if (source.type === 'ComfySwitchNode') {
      const port = source.inputs?.find(input => input.name === 'switch');
      const control = port?.link != null ? nodes.get(edges.get(port.link)?.[1] ?? -1) : undefined;
      const enabled = control?.type === 'PrimitiveBoolean' ? control.widgets_values?.[0] : port?.link == null ? source.widgets_values?.[0] : undefined;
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
    const values = node.widgets_values ?? [];
    if (!Array.isArray(values)) throw new ScanProblem('scanWidget', node.type);
    if (node.type === 'SaveVideo' && values.length === 4 && !keys.includes('format.codec')) keys.splice(2, 0, 'format.codec');
    let pos = 0;
    for (const key of keys) {
      if (!safeKey(key)) throw new ScanProblem('scanWidget', node.type);
      const value = values[pos++];
      if (value != null && key !== 'upload') inputs[key] = value;
      if (typeof value === 'number' && ['fixed','increment','decrement','randomize'].includes(String(values[pos]))
        && /^(seed|noise_seed|value)$/.test(key)) pos++;
    }
    if (values.length > pos && !['LoadImage','LoadVideo','JoinStringMulti','WD14Tagger|pysssss'].includes(node.type))
      throw new ScanProblem('scanWidget', node.type);
    for (const port of ports) {
      if (!safeKey(port.name)) throw new ScanProblem('scanLink', node.type);
      if (port.link != null) {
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
    if (!node.mode && /^(SaveImage|SaveImageAdvanced|SaveVideo|VHS_VideoCombine|SaveAnimatedWEBP|SaveAnimatedPNG)$/i.test(node.type)) visit(node);
  }
  if (!Object.keys(graph).length) throw new ScanProblem('scanOutput');
  return cloneWorkflow(graph);
}
