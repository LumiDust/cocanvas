import { expect, it } from 'vitest';
import { inspectSavedWorkflow, scanWorkflows } from './comfyDiscovery';

const info = {
  CLIPTextEncode: { input: { required: { text: ['STRING'] } } },
  SaveImage: { input: { required: { images: ['IMAGE'] } } },
  KSampler: { input: { required: { seed: ['INT'], steps: ['INT'] } } },
  StringConcatenate: { input: { required: { string_a: ['STRING'], string_b: ['STRING'], delimiter: ['STRING'] } } },
};
const raw = {
  nodes: [
    { id: 1, type: 'CLIPTextEncode', widgets_values: ['prompt'] },
    { id: 2, type: 'KSampler', inputs: [{ name: 'positive', link: 1 }], widgets_values: [12, 'randomize', 7] },
    { id: 3, type: 'SaveImage', inputs: [{ name: 'images', link: 2 }] },
    { id: 4, type: 'Unused' },
  ],
  links: [[1, 1, 0, 2, 0, 'CONDITIONING'], [2, 2, 0, 3, 0, 'IMAGE']],
};

it('discovers saved graphs, skipping duplicates, unsafe paths and unreadable files independently', async () => {
  const get = async (path: string) => {
    if (path.startsWith('/userdata?')) return ['a.json', 'a.json', '../x.json', '.index.json', 'bad.json', 'sub/b.json'];
    if (path === '/object_info') return info;
    if (path === '/userdata/workflows%2Fsub%2Fb.json') return raw;
    throw Error(path);
  };
  const existing = inspectSavedWorkflow('a.json', raw, info).workflow!;
  const result = await scanWorkflows(get, [existing], new AbortController().signal);
  expect(result.map(row => row.reason)).toEqual(['scanExisting', 'scanRead', 'scanReady']);
  const graph = result[2].workflow!.config.workflow;
  expect(graph['2'].inputs).toEqual({ positive: ['1', 0], seed: 12, steps: 7 });
  expect(graph['4']).toBeUndefined();
});

it('appends canvas text without replacing a linked prompt or using negative conditioning', () => {
  const graph = {
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'negative' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: ['3', 0] } },
    '3': { class_type: 'StringConcatenate', inputs: { string_a: 'a', string_b: 'b', delimiter: ',' } },
    '4': { class_type: 'KSampler', inputs: { seed: 5, steps: 10, positive: ['2', 0], negative: ['1', 0] } },
    '5': { class_type: 'SaveImage', inputs: { images: ['4', 0] } },
  };
  const row = inspectSavedWorkflow('test.json', graph, info);
  expect(row.workflow?.config.bindings?.prompt).toEqual({ nodeId: '6', input: 'string_b' });
  expect(row.workflow?.config.workflow['6'].inputs).toMatchObject({ string_a: ['3', 0] });
  expect(graph['2'].inputs.text).toEqual(['3', 0]);
});

it('blocks missing nodes, broken links and nested graphs', () => {
  expect(inspectSavedWorkflow('x', raw, {}).reason).toBe('scanNode');
  expect(inspectSavedWorkflow('x', { ...raw, links: [] }, info).reason).toBe('scanLink');
  expect(inspectSavedWorkflow('x', { ...raw, definitions: { subgraphs: [{}] } }, info).reason).toBe('scanSubgraph');
});
