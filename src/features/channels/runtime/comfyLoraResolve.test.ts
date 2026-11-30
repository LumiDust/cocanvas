import { beforeEach, describe, expect, it } from 'vitest';
import { comfyChannelJobFromRequest } from './comfyExecution';
import { useLoraLibraryStore } from '@/features/channels/store/loraLibraryStore';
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

const request = { model: 'custom:comfy-lora:wf', prompt: 'a tree', size: '1024x1024', aspect_ratio: '1:1', extra_params: {} } as never;
const withSelection = { model: 'custom:comfy-lora:wf', prompt: 'a tree', size: '1024x1024', aspect_ratio: '1:1',
  extra_params: { loras: { 'camera-angle': { name: 'explicit.safetensors', strength: 0.5 } } } } as never;

function tag(entries: { id: string; file: string; tags: string[] }[]) {
  useLoraLibraryStore.setState({ libraries: { 'http://127.0.0.1:8188': { entries: entries.map((entry) => ({ ...entry, updatedAt: 1 })), syncedAt: 1, missing: [] } } });
}

beforeEach(() => { useLoraLibraryStore.setState({ libraries: {} }); });

describe('comfy lora capability resolution', () => {
  it('fills the selection from the single tagged LoRA', () => {
    tag([{ id: 'qma', file: 'qma.safetensors', tags: ['camera-angle'] }]);
    const snapshot = comfyChannelJobFromRequest(config, 'wf', request, 'job-1');
    expect(snapshot.input.params.loras).toEqual({ 'camera-angle': { name: 'qma.safetensors', strength: 1 } });
  });

  it('never guesses when two LoRAs claim the same capability', () => {
    tag([{ id: 'a', file: 'a.safetensors', tags: ['camera-angle'] }, { id: 'b', file: 'b.safetensors', tags: ['camera-angle'] }]);
    expect(comfyChannelJobFromRequest(config, 'wf', request, 'job-2').input.params.loras).toBeUndefined();
  });

  it('keeps an explicit task selection over the library default', () => {
    tag([{ id: 'qma', file: 'qma.safetensors', tags: ['camera-angle'] }]);
    const snapshot = comfyChannelJobFromRequest(config, 'wf', withSelection, 'job-3');
    expect(snapshot.input.params.loras).toEqual({ 'camera-angle': { name: 'explicit.safetensors', strength: 0.5 } });
  });
});
