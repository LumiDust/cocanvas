import { beforeEach, describe, expect, it } from 'vitest';
import { comfyChannelJobFromRequest } from './comfyExecution';
import { useLoraLibraryStore } from '@/features/channels/store/loraLibraryStore';
import type { CustomProviderConfig } from '@/stores/customProvidersStore';

const config = {
  id: 'comfy-guard', label: 'Comfy', baseUrl: 'http://127.0.0.1:8188', apiKey: '', apiStyle: 'comfyui',
  models: ['wf'], supportsWebSearch: false, extraParams: { allowNoApiKey: true, auth: { mode: 'none' } },
  comfyWorkflows: { version: 1, selectedWorkflowId: 'wf', workflows: [{
    id: 'wf', name: 'H3', mediaType: 'video', config: {
      workflow: {
        '1': { class_type: 'UNETLoader', inputs: { unet_name: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors' } },
        '5': { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: 'saved.safetensors', strength_model: 1 } },
        '6': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
        '9': { class_type: 'SaveVideo', inputs: { images: ['6', 0] } },
      },
      bindings: { prompt: { nodeId: '6', input: 'text' }, loras: [{ nodeId: '5', nameInput: 'lora_name', strengthInput: 'strength_model', capability: 'style' }] },
      outputNodeIds: ['9'], pollIntervalMs: 500, pollTimeoutMs: 5000,
    },
  }] },
} as unknown as CustomProviderConfig;

const request = { model: 'custom:comfy-guard:wf', prompt: 'p', size: '768x1344', aspect_ratio: '9:16', extra_params: {} } as never;

beforeEach(() => { useLoraLibraryStore.setState({ libraries: {} }); });

describe('base model guard', () => {
  it('refuses a LoRA from another family', () => {
    useLoraLibraryStore.setState({ libraries: { 'http://127.0.0.1:8188': { syncedAt: 1, missing: [],
      entries: [{ id: 'd', file: 'denia.safetensors', alias: '德妮娅', tags: ['style'], baseModel: 'sdxl_base_v1-0', updatedAt: 1 }] } } });
    expect(() => comfyChannelJobFromRequest(config, 'wf', request, 'job-1')).toThrow(/底模/);
  });

  it('allows a matching family', () => {
    useLoraLibraryStore.setState({ libraries: { 'http://127.0.0.1:8188': { syncedAt: 1, missing: [],
      entries: [{ id: 'h', file: 'h3_style.safetensors', alias: 'H3 风格', tags: ['style'], baseModel: 'minimax_h3', updatedAt: 1 }] } } });
    expect(() => comfyChannelJobFromRequest(config, 'wf', request, 'job-2')).not.toThrow();
  });
});
