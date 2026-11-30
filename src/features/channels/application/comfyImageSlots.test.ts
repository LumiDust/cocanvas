import { describe, expect, it } from 'vitest';
import { expandImageSlots, imageSlotCapacity } from './comfyImageSlots';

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

describe('imageSlotCapacity', () => {
  it('reads names from the template block of the real object_info shape', () => {
    expect(imageSlotCapacity(realShape, workflow)).toBe(3);
  });

  it('reads the encoder capacity from object_info, not from the graph', () => {
    expect(imageSlotCapacity(objectInfo, workflow)).toBe(4);
    expect(imageSlotCapacity({}, workflow)).toBe(0);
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
