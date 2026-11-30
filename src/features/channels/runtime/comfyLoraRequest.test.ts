import { describe, expect, it } from 'vitest';
import { comfyChannelJobFromRequest } from './comfyExecution';
import type { CustomProviderConfig } from '@/stores/customProvidersStore';

const config = {
  id: 'comfy-lora', label: 'Comfy', baseUrl: 'http://127.0.0.1:8188', apiKey: '', apiStyle: 'comfyui',
  models: ['wf'], supportsWebSearch: false,
  extraParams: { allowNoApiKey: true, auth: { mode: 'none' } },
  comfyWorkflows: { version: 1, selectedWorkflowId: 'wf', workflows: [{
    id: 'wf', name: 'Edit', mediaType: 'image', config: {
      workflow: {
        '5': { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: 'saved.safetensors', strength_model: 1 } },
        '6': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
        '9': { class_type: 'SaveImage', inputs: { images: ['6', 0] } },
      },
      bindings: { prompt: { nodeId: '6', input: 'text' }, loras: [{ nodeId: '5', nameInput: 'lora_name', strengthInput: 'strength_model', capability: 'camera-angle' }] },
      outputNodeIds: ['9'], pollIntervalMs: 500, pollTimeoutMs: 5000,
    },
  }] },
} as unknown as CustomProviderConfig;

const withSelection = {
  model: 'custom:comfy-lora:wf', prompt: 'a tree', size: '1024x1024', aspect_ratio: '1:1',
  extra_params: { loras: { 'camera-angle': { name: 'qma.safetensors', strength: 0.8 } } },
} as never;

const withoutSelection = {
  model: 'custom:comfy-lora:wf', prompt: 'a tree', size: '1024x1024', aspect_ratio: '1:1', extra_params: {},
} as never;

describe('comfy lora request path', () => {
  it('carries the workflow slots and the task selection into the snapshot', () => {
    const snapshot = comfyChannelJobFromRequest(config, 'wf', withSelection, 'job-1');
    expect(snapshot.input.params.loras).toEqual({ 'camera-angle': { name: 'qma.safetensors', strength: 0.8 } });
    const adapter = snapshot.input.params.comfyuiSnapshot as { loras?: unknown };
    expect(adapter.loras).toEqual([{ nodeId: '5', nameInput: 'lora_name', strengthInput: 'strength_model', capability: 'camera-angle' }]);
  });

  it('omits the selection when the task names none', () => {
    const snapshot = comfyChannelJobFromRequest(config, 'wf', withoutSelection, 'job-2');
    expect(snapshot.input.params.loras).toBeUndefined();
  });
});
