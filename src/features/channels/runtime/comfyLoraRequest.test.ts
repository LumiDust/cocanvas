import { comfyAdapterSnapshotSchema } from './comfySnapshot';
import { createComfyUIAdapter } from '../adapters/comfyui/adapter';
import { describe, expect, it, vi } from 'vitest';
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

it.each(['image', 'video'] as const)('adds a temporary LoRA and steps to a slotless %s graph only when selected', async mediaType => {
  const provider = structuredClone(config);
  const wf = provider.comfyWorkflows!.workflows[0];
  wf.mediaType = mediaType;
  delete wf.config.bindings!.loras;
  delete wf.config.workflow['5'];
  wf.config.workflow['1'] = { class_type: 'UNETLoader', inputs: { unet_name: 'model.safetensors' } };
  wf.config.workflow['2'] = { class_type: 'BasicScheduler', inputs: { model: ['1', 0], steps: 20 } };
  wf.config.workflow['3'] = { class_type: 'BasicGuider', inputs: { model: ['1', 0] } };
  const request = { model: 'custom:comfy-lora:wf', prompt: 'test', size: '', extra_params: {
    comfySteps: 8, loras: { studio_auto: { name: 'motion.safetensors', strength: 0.65 } },
  } };
  const http = vi.fn().mockResolvedValue({ status: 200, body: { prompt_id: 'task' } });
  const adapter = createComfyUIAdapter({ http, getSecrets: vi.fn().mockResolvedValue({}) });
  for (const params of [request.extra_params, {}]) {
    const { input } = comfyChannelJobFromRequest(provider, 'wf', { ...request, extra_params: params } as never, 'local');
    await adapter.submit({ ...input, prompt: 'test' });
  }
  const [active, reset] = http.mock.calls.map(([call]) => call.body.json.prompt);
  expect(active['10']).toMatchObject({ class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: 'motion.safetensors', strength_model: 0.65 } });
  expect(active['2'].inputs).toMatchObject({ model: ['10', 0], steps: 8 });
  expect(active['3'].inputs.model).toEqual(['10', 0]);
  expect(reset['10']).toBeUndefined();
  expect(reset['2'].inputs).toEqual({ model: ['1', 0], steps: 20 });
  expect(wf.config.workflow['10']).toBeUndefined();
  const stacked = { studio_auto_1: { name: 'style.safetensors', strength: 0.4 }, ...request.extra_params.loras };
  const { input } = comfyChannelJobFromRequest(provider, 'wf', { ...request, extra_params: { loras: stacked } } as never, 'stack');
  const snapshot = comfyAdapterSnapshotSchema.parse(input.params.comfyuiSnapshot);
  expect(snapshot.loras).toHaveLength(2);
  expect(snapshot.bindings).not.toHaveProperty('loras');
  await adapter.submit({ ...input, prompt: 'test' });
  const output = http.mock.calls[2][0].body.json.prompt;
  expect(output['10'].inputs).toMatchObject({ model: ['1', 0], strength_model: 0.65 });
  expect(output['11'].inputs).toMatchObject({ model: ['10', 0], strength_model: 0.4, lora_name: 'style.safetensors' });
  expect(output['2'].inputs.model).toEqual(['11', 0]);
  expect(output['3'].inputs.model).toEqual(['11', 0]);
});
