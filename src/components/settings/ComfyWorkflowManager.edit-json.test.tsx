// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

// UiModal renders through a portal on document.body, which RTL cleanup does not remove.
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ComfyConnectionDialog } from './ComfyConnectionDialog';
import { ComfyWorkflowManager } from './ComfyWorkflowManager';
import { useCustomProvidersStore } from '@/stores/customProvidersStore';
import type { CustomProviderConfig } from '@/stores/customProvidersStore';

const workflow = {
  id: 'wf-1',
  name: 'Qwen Image 2.1 图像编辑',
  mediaType: 'image' as const,
  config: {
    workflow: {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_int8_convrot.safetensors' } },
      '6': { class_type: 'TextEncodeQwenImage21', inputs: { prompt: '' } },
      '9': { class_type: 'SaveImage', inputs: { images: ['8', 0] } },
    },
    bindings: {
      prompt: { nodeId: '6', input: 'prompt' },
      images: [],
    },
    outputNodeIds: ['9'],
    pollTimeoutMs: 120000,
  },
};

function provider(): CustomProviderConfig {
  return {
    id: 'comfy-local', label: 'ComfyUI 本地', apiStyle: 'comfyui', baseUrl: 'http://127.0.0.1:8188',
    mediaType: 'image', models: ['wf-1'], apiKey: '', endpointPath: '/prompt', httpMethod: 'POST',
    responseFormat: 'generic', supportsWebSearch: false, supportedResolutions: [], modelsPath: '',
    extraParams: {},
    comfyWorkflows: { version: 1, selectedWorkflowId: 'wf-1', workflows: [structuredClone(workflow)] },
  } as unknown as CustomProviderConfig;
}


async function openEditor() {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useCustomProvidersStore.setState({ providers: [provider()] });
  render(<ComfyWorkflowManager provider={provider()} onEdit={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: workflow.name + ' · ui.comfy.wfConfigure' }));
  fireEvent.click(await screen.findByText('ui.comfy.cfgAdvanced'));
  return {
    graph: screen.getByLabelText('settings.customProviders.workbench.fields.comfyWorkflow'),
    bindings: screen.getByLabelText('settings.customProviders.workbench.fields.comfyBindings'),
  };
}

describe('ComfyConnectionDialog', () => {
  it.each([
    ['none', 'None', ''],
    ['bearer', 'Bearer', ''],
    ['header', 'Header', 'X-Custom'],
    ['query', 'Query', 'custom_key'],
  ])('restores %s authentication', (mode, label, name) => {
    const connection = { ...provider(), extraParams: { auth: { mode, name } } };
    render(<ComfyConnectionDialog provider={connection} onClose={() => {}} />);
    expect(screen.getAllByText('ui.comfy.connAuth' + label).some(el => el.closest('button'))).toBe(true);
    if (name) expect(screen.getByDisplayValue(name)).toBeTruthy();
    else expect(screen.queryByText('ui.comfy.connAuthName')).toBeNull();
  });
});

describe('ComfyWorkflowManager workflow JSON editor', () => {
  it('saves a validated bindings edit back to the stored workflow', async () => {
    const fields = await openEditor();
    const bindings = JSON.parse((fields.bindings as HTMLTextAreaElement).value);
    bindings.loras = [{ nodeId: '200', nameInput: 'lora_name', strengthInput: 'strength_model' }];
    fireEvent.change(fields.bindings, { target: { value: JSON.stringify(bindings, null, 2) } });

    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const stored = useCustomProvidersStore.getState().providers[0]!;
    expect(stored.comfyWorkflows!.workflows[0]!.config.bindings?.loras).toEqual([
      { nodeId: '200', nameInput: 'lora_name', strengthInput: 'strength_model' },
    ]);
    expect(stored.comfyWorkflows!.workflows[0]!.config.pollTimeoutMs).toBe(120000);
    expect(stored.comfyWorkflows!.workflows[0]!.config.workflow['1']).toEqual(workflow.config.workflow['1']);
  });

  it('keeps invalid image slots out of the live editor and store', async () => {
    const fields = await openEditor();
    fireEvent.change(fields.bindings, { target: { value: '{"images":true}' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(useCustomProvidersStore.getState().providers[0]!.comfyWorkflows!.workflows[0]!.config).toEqual(workflow.config);
  });

  it('rejects malformed JSON without touching the store', async () => {
    const fields = await openEditor();
    fireEvent.change(fields.graph, { target: { value: '{ not json' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(useCustomProvidersStore.getState().providers[0]!.comfyWorkflows!.workflows[0]!.config.bindings?.loras).toBeUndefined();
  });

  it('rejects bindings that violate the schema and keeps the stored value', async () => {
    const fields = await openEditor();
    fireEvent.change(fields.bindings, { target: { value: JSON.stringify({ inventedKey: { nodeId: '1', input: 'x' } }) } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    const stored = useCustomProvidersStore.getState().providers[0]!;
    expect(Object.keys(stored.comfyWorkflows!.workflows[0]!.config.bindings ?? {})).toEqual(['prompt', 'images']);
  });
});
