import { describe, expect, it } from 'vitest';
import { suggestComfyUIBindings } from './comfyuiGateway';

describe('suggestComfyUIBindings', () => {
  it('binds a frame-count input and a path-based image loader on an H3 graph', () => {
    const bindings = suggestComfyUIBindings({
      '1': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: '', num_frames: 121, width: 768, height: 1344 } },
      '2': { class_type: 'LoadImageFromPath', inputs: { image: '' } },
    });
    expect(bindings.duration).toEqual({ nodeId: '1', input: 'num_frames' });
    expect(bindings.images).toEqual([{ nodeId: '2', input: 'image' }]);
    expect(bindings.prompt).toEqual({ nodeId: '1', input: 'prompt' });
  });

  it('honours an explicit OSC duration marker on a primitive node', () => {
    const bindings = suggestComfyUIBindings({
      '1': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: '' } },
      '5': { class_type: 'PrimitiveInt', inputs: { value: 121 }, _meta: { title: 'OSC:duration' } },
    });
    expect(bindings.duration).toEqual({ nodeId: '5', input: 'value' });
  });

  it('keeps every LoadImage variant usable as a reference slot', () => {
    const bindings = suggestComfyUIBindings({
      '3': { class_type: 'LoadImageFromPath', inputs: { image: 'a.png' } },
      '4': { class_type: 'LoadImage', inputs: { image: 'b.png' } },
    });
    expect(bindings.images).toEqual([{ nodeId: '3', input: 'image' }, { nodeId: '4', input: 'image' }]);
  });

  it('refuses to guess when two candidate nodes expose the same duration input', () => {
    const bindings = suggestComfyUIBindings({
      '1': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { length: 121 } },
      '2': { class_type: 'MiniMaxH3ImageToVideo', inputs: { length: 81 } },
    });
    expect(bindings.duration).toBeUndefined();
  });
});
