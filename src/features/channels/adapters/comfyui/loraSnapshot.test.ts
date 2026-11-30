import { describe, expect, it } from 'vitest';
import { createComfyUIJob, type ComfyUIConfig } from './adapter';
import type { JobInput } from '../../runtime/types';

const job = {
  jobId: 'job-1', channelId: 'channel-1', modelId: 'workflow-1', operation: 'image.generate',
  prompt: 'a tree', params: {}, refs: [], count: 1,
} as unknown as JobInput;

const config = {
  baseUrl: 'http://127.0.0.1:8188',
  workflow: {
    '5': { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: 'saved.safetensors', strength_model: 1 } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
  },
  bindings: {
    prompt: { nodeId: '6', input: 'text' },
    loras: [{ nodeId: '5', nameInput: 'lora_name', strengthInput: 'strength_model', capability: 'camera-angle' }],
  },
} as unknown as ComfyUIConfig;

describe('comfy lora slots', () => {
  it('travels with the job snapshot instead of being re-read from settings', () => {
    const created = createComfyUIJob(job, config);
    const snapshot = created.params.comfyuiSnapshot as { loras?: unknown };
    expect(snapshot.loras).toEqual([{ nodeId: '5', nameInput: 'lora_name', strengthInput: 'strength_model', capability: 'camera-angle' }]);
  });

  it('stays absent when the workflow declares no lora slot', () => {
    const created = createComfyUIJob(job, { ...config, bindings: { prompt: { nodeId: '6', input: 'text' } } } as unknown as ComfyUIConfig);
    expect((created.params.comfyuiSnapshot as { loras?: unknown }).loras).toBeUndefined();
  });
});
