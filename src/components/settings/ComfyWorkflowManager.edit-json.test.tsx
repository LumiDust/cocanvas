// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

// UiModal renders through a portal on document.body, which RTL cleanup does not remove.
afterEach(() => { document.body.innerHTML = ''; });
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

describe('ComfyWorkflowManager workflow JSON editor', () => {
  it('saves a validated bindings edit back to the stored workflow', async () => {
    useCustomProvidersStore.setState({ providers: [provider()] });
    render(<ComfyWorkflowManager provider={provider()} onEdit={() => {}} />);

    fireEvent.click(screen.getByTitle('ui.comfy.editJson'));
    const textareas = await screen.findAllByRole('textbox');
    expect(textareas).toHaveLength(3);
    const bindings = JSON.parse((textareas[1] as HTMLTextAreaElement).value);
    bindings.loras = [{ nodeId: '200', nameInput: 'lora_name', strengthInput: 'strength_model' }];
    fireEvent.change(textareas[1], { target: { value: JSON.stringify(bindings, null, 2) } });

    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const stored = useCustomProvidersStore.getState().providers[0]!;
    expect(stored.comfyWorkflows!.workflows[0]!.config.bindings?.loras).toEqual([
      { nodeId: '200', nameInput: 'lora_name', strengthInput: 'strength_model' },
    ]);
    expect(stored.comfyWorkflows!.workflows[0]!.config.workflow['1']).toEqual(workflow.config.workflow['1']);
  });

  it('rejects malformed JSON without touching the store', async () => {
    useCustomProvidersStore.setState({ providers: [provider()] });
    render(<ComfyWorkflowManager provider={provider()} onEdit={() => {}} />);

    fireEvent.click(screen.getByTitle('ui.comfy.editJson'));
    const textareas = await screen.findAllByRole('textbox');
    fireEvent.change(textareas[0], { target: { value: '{ not json' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(useCustomProvidersStore.getState().providers[0]!.comfyWorkflows!.workflows[0]!.config.bindings?.loras).toBeUndefined();
  });

  it('rejects bindings that violate the schema and keeps the stored value', async () => {
    useCustomProvidersStore.setState({ providers: [provider()] });
    render(<ComfyWorkflowManager provider={provider()} onEdit={() => {}} />);

    fireEvent.click(screen.getByTitle('ui.comfy.editJson'));
    const textareas = await screen.findAllByRole('textbox');
    fireEvent.change(textareas[1], { target: { value: JSON.stringify({ inventedKey: { nodeId: '1', input: 'x' } }) } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    const stored = useCustomProvidersStore.getState().providers[0]!;
    expect(Object.keys(stored.comfyWorkflows!.workflows[0]!.config.bindings ?? {})).toEqual(['prompt', 'images']);
  });
});
