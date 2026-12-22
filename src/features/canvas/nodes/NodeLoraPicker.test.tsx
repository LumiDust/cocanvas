// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useCustomProvidersStore } from '@/stores/customProvidersStore';
import { useLoraLibraryStore } from '@/features/channels/store/loraLibraryStore';
import { NodeLoraPicker } from './NodeLoraPicker';

const updateNodeData = vi.hoisted(() => vi.fn());
vi.mock('@/stores/canvasStore', () => ({ useCanvasStore: (read: (state: unknown) => unknown) => read({ nodes: [], updateNodeData }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/canvas/infrastructure/comfyProviderTransport', () => ({
  createComfyProviderTransport: () => ({ json: async (url: string) => url === '/models/loras' ? ['motion.safetensors', 'style.safetensors'] : {} }),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it.each(['image', 'video'])('shows LoRA with an empty library and saves %s node overrides', async mediaType => {
  useLoraLibraryStore.setState({ libraries: {} });
  useCustomProvidersStore.setState({ providers: [{
    id: 'local', apiStyle: 'comfyui', baseUrl: 'http://localhost:8188',
    comfyWorkflows: { version: 1, selectedWorkflowId: 'wf', workflows: [{
      id: 'wf', name: 'Test', mediaType, config: { workflow: {
        '1': { class_type: 'UNETLoader', inputs: { unet_name: 'model.safetensors' } },
        '2': { class_type: 'BasicScheduler', inputs: { model: ['1', 0], steps: 20 } },
      } },
    }] },
  } as never] });
  const config = { entryId: 'custom:local:wf', extraParams: { seed: 42 } };
  render(<NodeLoraPicker nodeId="n" modelId={config.entryId} config={config} />);
  fireEvent.click(screen.getByText('LoRA'));
  fireEvent.click(screen.getByText('ui.comfy.loraRefresh'));
  await screen.findByRole('option', { name: /motion/i });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'motion.safetensors' } });
  fireEvent.change(screen.getByLabelText('ui.comfy.loraStrength'), { target: { value: '0.65' } });
  fireEvent.click(screen.getByText(/stackLora/));
  fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'motion.safetensors' } });
  expect(screen.getByText('common.save').closest('button')?.disabled).toBe(true);
  fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'style.safetensors' } });
  fireEvent.click(screen.getByText(/stackLora/));
  fireEvent.click(screen.getAllByText('ui.comfy.removeLora')[2]);
  expect(screen.getAllByRole('combobox')).toHaveLength(2);
  fireEvent.change(screen.getByPlaceholderText('20'), { target: { value: '8' } });
  fireEvent.click(screen.getByText('common.save'));
  expect(updateNodeData).toHaveBeenCalledWith('n', { modelConfig: {
    entryId: config.entryId, extraParams: { seed: 42, comfySteps: 8, loras: { studio_auto: { name: 'motion.safetensors', strength: 0.65 }, studio_auto_1: { name: 'style.safetensors', strength: 1 } } },
  } });
});

it('disables inherited slots without syncing and restores the previous replacement after reopening', () => {
  useLoraLibraryStore.setState({ libraries: {} });
  useCustomProvidersStore.setState({ providers: [{
    id: 'local', apiStyle: 'comfyui', baseUrl: 'http://localhost:8188',
    comfyWorkflows: { version: 1, selectedWorkflowId: 'wf', workflows: [{
      id: 'wf', name: 'Anima', mediaType: 'image', config: { workflow: {
        '1': { class_type: 'UNETLoader', inputs: { unet_name: 'anima.safetensors' } },
        '401': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: 'style', strength_model: 1.0000000000000002 } },
        '414': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['401', 0], lora_name: 'character', strength_model: 1 } },
      } },
    }] },
  } as never] });
  const replacement = { name: 'new.safetensors', strength: 0.65 };
  const added = { name: 'extra.safetensors', strength: 0.5 };
  const config = { extraParams: { seed: 42, loras: { '414': replacement, studio_auto: added } } };
  const view = render(<NodeLoraPicker nodeId="n" modelId="custom:local:wf" config={config} />);
  const open = () => fireEvent.click(screen.getByTitle('ui.comfy.nodeSettings'));
  open();
  expect(screen.getByText(/#401 .*style × 1$/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'ui.comfy.disableLora #401' }));
  expect(screen.getAllByRole('combobox')).toHaveLength(2);
  fireEvent.click(screen.getByText('common.cancel'));
  expect(updateNodeData).not.toHaveBeenCalled();
  open();
  expect(screen.getAllByRole('combobox')).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: 'ui.comfy.disableLora #414' }));
  fireEvent.click(screen.getByText('ui.comfy.disableAllLoras'));
  expect(screen.getAllByRole('combobox')).toHaveLength(1);
  fireEvent.click(screen.getByText('common.save'));
  const saved = updateNodeData.mock.calls[0][1].modelConfig;
  expect(saved.extraParams).toEqual({ seed: 42, loras: {
    '401': { disabled: true }, '414': { disabled: true, previous: replacement }, studio_auto: added,
  } });
  view.rerender(<NodeLoraPicker nodeId="n" modelId="custom:local:wf" config={saved} />);
  open();
  fireEvent.click(screen.getByText('ui.comfy.restoreAllLoras'));
  fireEvent.click(screen.getByText('common.save'));
  expect(updateNodeData).toHaveBeenLastCalledWith('n', { modelConfig: config });
});
