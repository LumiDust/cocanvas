import { describe, expect, it } from 'vitest';
import {
  describeGraphNode, detectLoraSlots, findBaseModelNode, inferWorkflowMediaType,
  insertLoraLoaderNode, listBindingCandidates, readLoraNodeDefaults, removeLoraLoaderNode,
  writeLoraNodeDefaults,
} from './comfyWorkflowGraph';

const graph = {
  '1': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_int8_convrot.safetensors' } },
  '2': { class_type: 'QwenImage21Cache', inputs: { model: ['1', 0] } },
  '3': { class_type: 'CLIPLoader', inputs: { clip_name: 'x.safetensors' } },
  '6': { class_type: 'TextEncodeQwenImage21', inputs: { prompt: 'a tree', resolution: 1024, clip: ['3', 0] } },
  '7': { class_type: 'KSampler', inputs: { seed: 0, noise_seed: 0, model: ['2', 0] } },
  '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0] } },
  '9': { class_type: 'SaveImage', _meta: { title: '@save' }, inputs: { images: ['8', 0] } },
  '11': { class_type: 'LoadImage', inputs: { image: 'example.png' } },
};

const h3Graph = {
  '127': { class_type: 'UNETLoader', inputs: { unet_name: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors' } },
  '126': { class_type: 'BasicGuider', inputs: { model: ['127', 0], conditioning: ['136', 0] } },
  '124': { class_type: 'BasicScheduler', inputs: { model: ['127', 0] } },
  '129': { class_type: 'RandomNoise', inputs: { noise_seed: 123 } },
  '132': { class_type: 'PrimitiveFloat', inputs: { value: 5 } },
  '136': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: 'walk', width: 1344, height: 768 } },
  '92': { class_type: 'SaveVideo', inputs: { video: ['130', 0] } },
};

describe('listBindingCandidates', () => {
  it('lists text, seed, geometry, image and output candidates with readable labels', () => {
    const candidates = listBindingCandidates(graph as never);
    expect(candidates.prompt.map((c) => `${c.nodeId}.${c.input}`)).toEqual(['6.prompt']);
    expect(candidates.prompt[0].label).toContain('TextEncodeQwenImage21 · #6');
    expect(candidates.seed.map((c) => `${c.nodeId}.${c.input}`)).toEqual(['7.seed', '7.noise_seed']);
    expect(candidates.images.map((c) => `${c.nodeId}.${c.input}`)).toEqual(['11.image']);
    expect(candidates.images[0].label).toContain('example.png');
    expect(candidates.outputs.map((c) => `${c.nodeId}`)).toEqual(['9']);
    expect(candidates.width).toEqual([]);
  });

  it('recognises MiniMax H3 prompt, width, height, PrimitiveFloat duration and SaveVideo', () => {
    const candidates = listBindingCandidates(h3Graph as never);
    expect(candidates.prompt.map((c) => `${c.nodeId}.${c.input}`)).toEqual(['136.prompt']);
    expect(candidates.seed.map((c) => `${c.nodeId}.${c.input}`)).toEqual(['129.noise_seed']);
    expect(candidates.width.map((c) => `${c.nodeId}.${c.input}`)).toEqual(['136.width']);
    expect(candidates.height.map((c) => `${c.nodeId}.${c.input}`)).toEqual(['136.height']);
    expect(candidates.duration.map((c) => `${c.nodeId}.${c.input}`)).toEqual(['132.value']);
    expect(candidates.outputs.map((c) => `${c.nodeId}`)).toEqual(['92']);
  });

  it('skips link-valued inputs as bindable candidates', () => {
    const candidates = listBindingCandidates(graph as never);
    expect(candidates.prompt.some((c) => c.input === 'clip')).toBe(false);
  });
});

describe('inferWorkflowMediaType & describeGraphNode', () => {
  it('infers video vs image from output/generator node classes', () => {
    expect(inferWorkflowMediaType(graph as never)).toBe('image');
    expect(inferWorkflowMediaType(h3Graph as never)).toBe('video');
  });

  it('describes LoadImage and scalar nodes in human-readable form', () => {
    expect(describeGraphNode(graph as never, '11', 'image')).toBe('LoadImage · #11 (example.png)');
    expect(describeGraphNode(graph as never, '6', 'prompt')).toBe('TextEncodeQwenImage21 · #6 · prompt');
    expect(describeGraphNode(graph as never, '404', 'text')).toBe('#404 · text');
  });
});

describe('detectLoraSlots', () => {
  it('reads loader nodes into slot declarations', () => {
    const withLora = {
      ...graph,
      '5': { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: 'a.safetensors', strength_model: 1, model: ['1', 0] } },
      '12': { class_type: 'LoraLoader', inputs: { lora_name: 'b.safetensors', strength_model: 0.8 } },
    };
    expect(detectLoraSlots(withLora as never)).toEqual([
      { nodeId: '5', nameInput: 'lora_name', strengthInput: 'strength_model' },
      { nodeId: '12', nameInput: 'lora_name', strengthInput: 'strength_model' },
    ]);
  });

  it('finds nothing in a graph without loaders', () => {
    expect(detectLoraSlots(graph as never)).toEqual([]);
  });
});

describe('findBaseModelNode', () => {
  it('returns the unet loader and its file', () => {
    expect(findBaseModelNode(graph as never)).toEqual({ nodeId: '1', file: 'qwen_image_2.1_int8_convrot.safetensors', className: 'UNETLoader' });
  });
});

describe('insertLoraLoaderNode, read/write defaults & removeLoraLoaderNode', () => {
  it('inserts after the base node, updates defaults, and removes cleanly by restoring links', () => {
    const { workflow, nodeId, rewired } = insertLoraLoaderNode(graph as never, { defaultLoraFile: 'qma.safetensors' });
    expect(nodeId).toBe('12');
    expect(workflow[nodeId]).toMatchObject({ class_type: 'LoraLoaderModelOnly', inputs: { lora_name: 'qma.safetensors', strength_model: 1, model: ['1', 0] } });
    expect((workflow['2'] as { inputs: Record<string, unknown> }).inputs.model).toEqual([nodeId, 0]);
    expect((workflow['7'] as { inputs: Record<string, unknown> }).inputs.model).toEqual(['2', 0]);
    expect(rewired).toEqual(['2.model']);

    const slot = { nodeId, nameInput: 'lora_name', strengthInput: 'strength_model' };
    expect(readLoraNodeDefaults(workflow, slot)).toEqual({ name: 'qma.safetensors', strength: 1 });
    const updated = writeLoraNodeDefaults(workflow, slot, { name: 'other.safetensors', strength: 0.75 });
    expect(readLoraNodeDefaults(updated, slot)).toEqual({ name: 'other.safetensors', strength: 0.75 });

    const removed = removeLoraLoaderNode(updated, nodeId);
    expect(removed.removed).toBe(true);
    expect(removed.rewired).toBe(1);
    expect(removed.workflow[nodeId]).toBeUndefined();
    expect((removed.workflow['2'] as { inputs: Record<string, unknown> }).inputs.model).toEqual(['1', 0]);
  });

  it('rejects a graph whose base has no model consumers', () => {
    const lonely = { '1': { class_type: 'UNETLoader', inputs: { unet_name: 'x.safetensors' } } };
    expect(() => insertLoraLoaderNode(lonely as never)).toThrow(/no model input/i);
  });
});
