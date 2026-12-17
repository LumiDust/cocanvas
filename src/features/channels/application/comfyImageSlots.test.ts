import { prepareComfyUIWorkflow } from '@/features/canvas/infrastructure/comfyuiGateway';
import { describe, expect, it } from 'vitest';
import { imageReferenceIssue, referenceLimits, referencePlan, expandImageSlots, imageSlotCapacity, pruneImageSlots } from './comfyImageSlots';

const objectInfo = { TextEncodeQwenImage21: { input: { required: {
  clip: ['CLIP'], images: ['COMFY_AUTOGROW_V3', { names: ['image_1', 'image_2', 'image_3', 'image_4'] }],
} } } };

const workflow = {
  '6': { class_type: 'TextEncodeQwenImage21', inputs: { prompt: '', 'images.image_1': ['11', 0] } },
  '11': { class_type: 'LoadImage', inputs: { image: '' } },
  '9': { class_type: 'SaveImage', inputs: { images: ['6', 0] } },
};

const realShape = { TextEncodeQwenImage21: { input: { required: {
  images: ['COMFY_AUTOGROW_V3', { tooltip: 'x', template: { input: {}, names: ['image_1', 'image_2', 'image_3'], min: 1 } }],
} } } };

it('checks the same image limits for explicit bindings, custom loaders and dynamic workflows', () => {
  const graph = { '8': { class_type: 'CustomLoadImage', inputs: { image: '' } } };
  const one = referencePlan({ workflow: graph }).images;
  expect(one).toEqual({ min: 1, max: 1 });
  expect(imageReferenceIssue(one, 0)).toBe('ui.comfy.imagesMissing');
  expect(imageReferenceIssue(one, 1)).toBeUndefined();
  expect(imageReferenceIssue(one, 2)).toBe('ui.comfy.imagesExceeded');
  expect(imageReferenceIssue(undefined, 3)).toBeUndefined();
  const dynamic = referencePlan({ workflow, referenceLimits: referenceLimits(realShape, workflow) }).images;
  expect(imageReferenceIssue(dynamic, 3)).toBeUndefined();
  expect(imageReferenceIssue(dynamic, 4)).toBe('ui.comfy.imagesExceeded');
  const manual = referencePlan({ workflow: graph, bindings: { images: [{ nodeId: '8', input: 'image' }] } });
  expect(manual.images).toEqual(one);
});

describe('imageSlotCapacity', () => {
  it('reads names from the template block of the real object_info shape', () => {
    expect(imageSlotCapacity(realShape, workflow)).toBe(3);
  });

  it('reads the encoder capacity from object_info, not from the graph', () => {
    expect(imageSlotCapacity(objectInfo, workflow)).toBe(4);
    expect(imageSlotCapacity({}, workflow)).toBe(0);
  });
});

describe('pruneImageSlots', () => {
  it('drops unfilled slots and rebuilds the encoder links', () => {
    const workflow = {
      '6': { class_type: 'TextEncodeQwenImage21', inputs: { 'images.image_1': ['11', 0], 'images.image_2': ['12', 0] } },
      '11': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
      '12': { class_type: 'LoadImage', inputs: { image: '' } },
    };
    const result = pruneImageSlots(workflow, [{ nodeId: '11', input: 'image' }, { nodeId: '12', input: 'image' }], 1);
    expect(result.removed).toBe(1);
    expect(Object.keys(result.workflow).sort()).toEqual(['11', '6']);
    expect((result.workflow['6'] as { inputs: Record<string, unknown> }).inputs).toEqual({ 'images.image_1': ['11', 0] });
  });
});

describe('expandImageSlots', () => {
  it('appends only the missing LoadImage slots and wires each one', () => {
    const result = expandImageSlots(workflow, [{ nodeId: '11', input: 'image' }], 3);
    expect(result.added).toBe(2);
    expect(result.bindings).toEqual([{ nodeId: '11', input: 'image' }, { nodeId: '12', input: 'image' }, { nodeId: '13', input: 'image' }]);
    expect((result.workflow['6'] as { inputs: Record<string, unknown> }).inputs['images.image_3']).toEqual(['13', 0]);
  });

  it('does nothing when the workflow already has enough slots', () => {
    const result = expandImageSlots(workflow, [{ nodeId: '11', input: 'image' }], 1);
    expect(result.added).toBe(0);
  });
});

describe('dynamic reference inputs', () => {
  const h3 = {
    '1': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: {
      prompt: 'test', 'ref_images.ref_image_0': ['2', 0], 'ref_images.ref_image_1': ['3', 0],
      'ref_videos.ref_video_0': ['5', 0], 'ref_video_audios.ref_video_audio_0': ['5', 1],
    } },
    '2': { class_type: 'LoadImage', inputs: { image: '' } },
    '3': { class_type: 'LoadImage', inputs: { image: '' } },
    '4': { class_type: 'LoadVideo', inputs: { file: '' } },
    '5': { class_type: 'GetVideoComponents', inputs: { video: ['4', 0] } },
  };
  const config = { workflow: h3, mediaType: 'video' as const, bindings: { images: [] },
    outputNodeIds: [], pollTimeoutMs: 5000, pollIntervalMs: 500 };
  const run = (images: number, videos: number) => {
    const reference_images = Array.from({ length: images }, (_, i) => 'img' + i + '.png');
    const reference_videos = Array.from({ length: videos }, (_, i) => 'clip' + i + '.mp4');
    return prepareComfyUIWorkflow(config, { prompt: 'abc', model: 'wf', size: 'workflow', aspect_ratio: 'auto',
      reference_images, reference_videos }, reference_images, reference_videos);
  };

  it('accepts just one image, no video and no dangling decoder or audio link', () => {
    expect(run(1, 0)).toEqual({
      '1': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: 'abc', 'ref_images.ref_image_0': ['2', 0] } },
      '2': { class_type: 'LoadImage', inputs: { image: 'img0.png' } },
    });
    expect(Object.keys(run(0, 0))).toEqual(['1']);
    expect(Object.keys(h3)).toHaveLength(5);
  });

  it('grows and connects additional images and paired videos up to server limits', () => {
    const graph = run(9, 3);
    const fields = graph['1'].inputs as Record<string, [string, number]>;
    const input = (id: string) => graph[id].inputs as Record<string, unknown>;
    for (let i = 0; i < 9; i++) expect(input(fields['ref_images.ref_image_' + i][0]).image).toBe('img' + i + '.png');
    for (let i = 0; i < 3; i++) {
      const [decoder] = fields['ref_videos.ref_video_' + i];
      expect(fields['ref_video_audios.ref_video_audio_' + i]).toEqual([decoder, 1]);
      expect(input((input(decoder).video as string[])[0]).file).toBe('clip' + i + '.mp4');
    }
    expect(() => run(10, 0)).toThrow('只有 9');
    expect(() => run(1, 4)).toThrow('最多支持 3');
  });

  it('uses advertised limits and honors a smaller user cap', () => {
    const spec = (min: number, max: number) => ['COMFY_AUTOGROW_V3', { template: { min, max } }];
    const limits = referenceLimits({ MiniMaxH3ReferenceToVideo: { input: { optional: {
      ref_images: spec(1, 6), ref_videos: spec(0, 2),
    } } } }, h3);
    expect(referencePlan({ workflow: h3, referenceLimits: limits, bindings: { maxImages: 4 } })).toMatchObject({
      images: { min: 1, max: 4 }, videos: { min: 0, max: 2 },
    });
  });

  it('does not remove a shared guide or a required reference video', () => {
    const graph = { ...h3, '6': { class_type: 'Guide', inputs: { image: ['3', 0], frames: ['5', 0] } } };
    const plan = referencePlan({ workflow: graph });
    expect(plan.images).toEqual({ min: 2, max: 2 });
    expect(plan.videos).toEqual({ min: 1, max: 1 });
    expect(plan.resize(1, 0).workflow).toEqual(graph);
  });

  it('supports Qwen without existing slots and leaves unrelated nodes intact', () => {
    const graph = { '6': { class_type: 'TextEncodeQwenImage21', inputs: { prompt: '' } } };
    const plan = referencePlan({ workflow: graph });
    expect(plan.images).toEqual({ min: 0, max: 16 });
    expect(plan.resize(2, 0).workflow['6'].inputs).toEqual({ prompt: '', 'images.image_1': ['7', 0], 'images.image_2': ['8', 0] });
    expect(referencePlan({ workflow }).resize(0, 0).workflow['9']).toEqual(workflow['9']);
  });
});
