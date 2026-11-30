import { describe, expect, it, vi } from 'vitest';
import { createComfyUIAdapter, createComfyUIJob } from './adapter';
import type { JobInput } from '../../runtime/types';

const workflow = {
  '1': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_int8_convrot.safetensors' } },
  '5': { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: 'saved.safetensors', strength_model: 1 } },
  '6': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
  '9': { class_type: 'SaveImage', inputs: { images: ['6', 0] } },
};

const job = {
  jobId: 'job-1', channelId: 'c', modelId: 'wf', operation: 'image.generate', prompt: 'a tree',
  params: { loras: { 'camera-angle': { name: 'qma.safetensors', strength: 1.5 } } }, refs: [], count: 1,
} as unknown as JobInput;

describe('comfy lora submission', () => {
  it('writes the chosen file and strength into the submitted graph', async () => {
    const http = vi.fn().mockResolvedValue({ status: 200, body: { prompt_id: 'task-1' } });
    const adapter = createComfyUIAdapter({ http, getSecrets: vi.fn().mockResolvedValue({}) });
    const prepared = createComfyUIJob({ ...job, params: {} } as unknown as JobInput, {
      baseUrl: 'http://127.0.0.1:8188', workflow,
      bindings: { prompt: { nodeId: '6', input: 'text' }, loras: [{ nodeId: '5', nameInput: 'lora_name', strengthInput: 'strength_model', capability: 'camera-angle' }] },
      outputNodeIds: ['9'],
    } as never);
    const submitted = { ...prepared, params: { ...prepared.params, loras: { 'camera-angle': { name: 'qma.safetensors', strength: 1.5 } } } };
    await adapter.submit(submitted);
    const body = http.mock.calls[0][0].body as { json: { prompt: Record<string, { inputs: Record<string, unknown> }> } };
    expect(body.json.prompt['5'].inputs).toMatchObject({ lora_name: 'qma.safetensors', strength_model: 1.5 });
  });
});
