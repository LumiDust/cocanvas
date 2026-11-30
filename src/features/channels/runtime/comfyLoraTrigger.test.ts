import { beforeEach, describe, expect, it } from 'vitest';
import { comfyChannelJobFromRequest } from './comfyExecution';
import { useLoraLibraryStore } from '@/features/channels/store/loraLibraryStore';
import type { CustomProviderConfig } from '@/stores/customProvidersStore';

const config = {
  id: 'comfy-trigger', label: 'Comfy', baseUrl: 'http://127.0.0.1:8188', apiKey: '', apiStyle: 'comfyui',
  models: ['wf'], supportsWebSearch: false, extraParams: { allowNoApiKey: true, auth: { mode: 'none' } },
  comfyWorkflows: { version: 1, selectedWorkflowId: 'wf', workflows: [{
    id: 'wf', name: 'Edit', mediaType: 'image', config: {
      workflow: {
        '1': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_int8_convrot.safetensors' } },
        '5': { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: 'saved.safetensors', strength_model: 1 } },
        '6': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
        '9': { class_type: 'SaveImage', inputs: { images: ['6', 0] } },
      },
      bindings: { prompt: { nodeId: '6', input: 'text' }, loras: [{ nodeId: '5', nameInput: 'lora_name', strengthInput: 'strength_model', capability: 'camera-angle' }] },
      outputNodeIds: ['9'], pollIntervalMs: 500, pollTimeoutMs: 5000,
    },
  }] },
} as unknown as CustomProviderConfig;

const request = { model: 'custom:comfy-trigger:wf', prompt: 'a tree', size: '1024x1024', aspect_ratio: '1:1', extra_params: {} } as never;

beforeEach(() => {
  useLoraLibraryStore.setState({ libraries: { 'http://127.0.0.1:8188': { syncedAt: 1, missing: [], entries: [
    { id: 'q', file: 'qma.safetensors', alias: '多角度机位', tags: ['camera-angle'], baseModel: 'qwen_image_2',
      triggerWords: ['<qma>', 'multi view'], updatedAt: 1 },
  ] } } });
});

describe('trigger words', () => {
  it('prepends the words the prompt is missing', () => {
    const snapshot = comfyChannelJobFromRequest(config, 'wf', request, 'job-1');
    expect(snapshot.input.params.loraTriggers).toEqual(['<qma>', 'multi view']);
  });

  it('does not repeat a word the prompt already has', () => {
    const withWord = { model: 'custom:comfy-trigger:wf', prompt: '<qma> a tree', size: '1024x1024', aspect_ratio: '1:1', extra_params: {} } as never;
    expect(comfyChannelJobFromRequest(config, 'wf', withWord, 'job-2').input.params.loraTriggers).toEqual(['multi view']);
  });
});
