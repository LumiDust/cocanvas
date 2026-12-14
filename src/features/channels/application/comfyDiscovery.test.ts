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

it('blocks missing nodes, broken links and malformed subgraph definitions', () => {
  expect(inspectSavedWorkflow('x', raw, {}).reason).toBe('scanNode');
  expect(inspectSavedWorkflow('x', { ...raw, links: [] }, info).reason).toBe('scanLink');
  expect(inspectSavedWorkflow('x', { ...raw, definitions: { subgraphs: [{}] } }, info).reason).toBe('scanSubgraph');
});

// A single encoder can expose both conditionings. Its prompt is still positive.
it('keeps Qwen positive and negative ports distinct inside an expanded subgraph', () => {
  const group = {
    id: 'encoder', inputs: [{ name: 'prompt' }],
    nodes: [{ id: 1, type: 'TextEncodeQwenImage21', inputs: [{ name: 'prompt', widget: {}, link: 1 }], widgets_values: ['default'] }],
    links: [
      { id: 1, origin_id: -10, origin_slot: 0, target_id: 1, target_slot: 0, type: 'STRING' },
      { id: 2, origin_id: 1, origin_slot: 0, target_id: -20, target_slot: 0, type: 'CONDITIONING' },
      { id: 3, origin_id: 1, origin_slot: 1, target_id: -20, target_slot: 1, type: 'CONDITIONING' },
    ],
  };
  const file = { definitions: { subgraphs: [group] }, nodes: [
    { id: 1, type: 'encoder', widgets_values_named: { prompt: 'instance' } },
    { ...raw.nodes[1], inputs: [{ name: 'positive', link: 1 }, { name: 'negative', link: 3 }] }, raw.nodes[2],
  ], links: [...raw.links, [3, 1, 1, 2, 1, 'CONDITIONING']] };
  const row = inspectSavedWorkflow('qwen.json', file, { ...info, TextEncodeQwenImage21: { input: { required: { prompt: ['STRING'] } } } });
  expect(row.reason).toBe('scanReady');
  const config = row.workflow!.config;
  const id = config.bindings!.prompt!.nodeId;
  expect(config.workflow[id].inputs).toEqual({ prompt: 'instance' });
  expect(config.workflow['2'].inputs).toMatchObject({ positive: [id, 0], negative: [id, 1] });
  expect(group.nodes[0].widgets_values).toEqual(['default']);
});

it('expands enabled Power LoRAs in order and preserves separate CLIP strength', () => {
  const nodes = [
    { id: 4, type: 'Base' },
    { id: 5, type: 'Power Lora Loader (rgthree)', inputs: [{ name: 'model', link: 3 }, { name: 'clip', link: 4 }],
      widgets_values: [{}, { on: true, lora: 'a', strength: 0.5, strengthTwo: 0 }, { on: false, lora: 'b' },
        { on: true, lora: 'c', strength: 0.6 }] },
    { ...raw.nodes[0], inputs: [{ name: 'clip', link: 5 }] },
    { ...raw.nodes[1], inputs: [...raw.nodes[1].inputs!, { name: 'model', link: 6 }] }, raw.nodes[2],
  ];
  const row = inspectSavedWorkflow('lora.json', { nodes, links: [...raw.links,
    [3,4,0,5,0,'MODEL'], [4,4,1,5,1,'CLIP'], [5,5,1,1,0,'CLIP'], [6,5,0,2,1,'MODEL'],
  ] }, { ...info, Base: { input: {} }, LoraLoader: { input: {} } });
  const config = row.workflow!.config;
  expect(config.bindings?.loras).toHaveLength(2);
  expect(config.workflow['6'].inputs).toMatchObject({ lora_name: 'a', strength_model: 0.5, strength_clip: 0 });
  expect(config.workflow['5'].inputs).toMatchObject({ lora_name: 'c', model: ['6', 0], clip: ['6', 1] });
});

it('selects a server video or skips only a fully optional branch', () => {
  const graph = {
    '1': { class_type: 'LoadVideo', inputs: { file: '' } },
    '2': { class_type: 'GetVideoComponents', inputs: { video: ['1', 0] } },
    '3': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: '', 'ref_videos.ref_video_0': ['2', 0] } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['3', 0] } },
  };
  const metadata = (min: number) => ({
    LoadVideo: { input: { required: { file: ['COMBO', { options: ['a.mp4'] }] } } },
    GetVideoComponents: { input: {} }, SaveVideo: { input: {} },
    MiniMaxH3ReferenceToVideo: { input: { required: { ref_videos: ['COMFY_AUTOGROW_V3', { template: { min } }] } } },
  });
  const row = inspectSavedWorkflow('video.json', graph, metadata(0));
  expect(row.reason).toBe('scanReady');
  expect(row.chooseVideo!('1', 'a.mp4').workflow?.config.workflow['1'].inputs).toEqual({ file: 'a.mp4' });
  expect(row.chooseVideo!('1', ':skip').workflow?.config.workflow).toEqual({
    '3': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: '' } }, '4': graph['4'],
  });
  expect(inspectSavedWorkflow('required.json', graph, metadata(1)).chooseVideo!('1', ':skip').workflow?.config.workflow['1'].inputs).toEqual({ file: '' });
  expect(graph['1'].inputs.file).toBe('');
});

it('converts a single preview on a copy and keeps interactive tools out of generation', () => {
  const file = { ...raw, nodes: [...raw.nodes.slice(0, 2), { ...raw.nodes[2], type: 'PreviewImage' }] };
  const row = inspectSavedWorkflow('preview.json', file, info);
  expect(row.preview).toBe(true);
  expect(row.workflow?.config.workflow['3'].class_type).toBe('SaveImage');
  expect(file.nodes[2].type).toBe('PreviewImage');
  expect(inspectSavedWorkflow('compare.json', { nodes: [{ id: 1, type: 'GH_ImageVideoComparer' }], links: [] }, info).reason).toBe('scanCompareOnly');
});

it('synchronizes matching SCAIL branches even after changing the video', () => {
  const graph = {
    '1': { class_type: 'CLIPTextEncode', inputs: { text: 'same' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'same' } },
    '3': { class_type: 'WanSCAILToVideo', inputs: { positive: ['1', 0], video: ['6', 0] } },
    '4': { class_type: 'WanSCAILToVideo', inputs: { positive: ['2', 0], video: ['6', 0] } },
    '5': { class_type: 'SaveVideo', inputs: { video: ['4', 0] } },
    '6': { class_type: 'LoadVideo', inputs: { file: 'a.mp4' } },
  };
  const row = inspectSavedWorkflow('motion.json', graph, {
    ...info, LoadVideo: { input: { required: { file: [['a.mp4','b.mp4']] } } },
    WanSCAILToVideo: { input: {} }, SaveVideo: { input: {} }, PrimitiveStringMultiline: { input: {} },
  });
  expect(row.workflow?.config.workflow['6'].inputs).toEqual({ file: '' });
  const changed = row.chooseVideo!('6', 'b.mp4');
  expect(changed.shared).toBe(true);
  const config = changed.workflow!.config;
  for (const id of ['1', '2']) expect(config.workflow[id].inputs).toEqual({ text: [config.bindings!.prompt!.nodeId, 0] });
  expect(config.workflow['6'].inputs).toEqual({ file: 'b.mp4' });
  expect(graph['6'].inputs.file).toBe('a.mp4');
});
