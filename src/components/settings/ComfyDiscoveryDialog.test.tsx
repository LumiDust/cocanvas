// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useCustomProvidersStore, type CustomProviderConfig } from '@/stores/customProvidersStore';
import { ComfyWorkflowManager } from './ComfyWorkflowManager';

const json = vi.hoisted(() => vi.fn());
vi.mock('@/features/canvas/infrastructure/comfyProviderTransport', () => ({
  createComfyProviderTransport: () => ({ json }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('scans on demand and imports only checked compatible copies after confirmation', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const provider = { id: 'local', label: 'Local', apiStyle: 'comfyui', baseUrl: 'http://localhost:8188',
    models: [], comfyWorkflows: { version: 1, workflows: [], selectedWorkflowId: null } } as unknown as CustomProviderConfig;
  const save = vi.spyOn(useCustomProvidersStore.getState(), 'importComfyWorkflows').mockResolvedValue();
  json.mockImplementation(async (path: string) => {
    if (path.startsWith('/userdata?')) return ['one.json', 'two.json', 'bad.json'];
    if (path === '/object_info') return { CLIPTextEncode: { input: {} }, SaveImage: { input: {} } };
    if (path.endsWith('bad.json')) return {};
    return { '1': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
      '2': { class_type: 'SaveImage', inputs: { images: ['1', 0] } } };
  });
  render(<ComfyWorkflowManager provider={provider} onEdit={() => {}} />);
  expect(json).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('ui.comfy.scan'));
  await screen.findByText('bad.json');
  expect((screen.getByRole('checkbox', { name: /bad.json/ }) as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByText('ui.comfy.scanAll'));
  fireEvent.click(screen.getByRole('checkbox', { name: /two.json/ }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('ui.comfy.scanImport'));
  await waitFor(() => expect(save).toHaveBeenCalledWith('local', [expect.objectContaining({ name: 'one' })]));
  expect(json.mock.calls.every(([, method]) => method === 'GET')).toBe(true);
});

it('filters by category and resets a skipped optional video without importing', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const provider = { id: 'local', label: 'Local', apiStyle: 'comfyui', baseUrl: 'http://localhost:8188',
    models: [], comfyWorkflows: { version: 1, workflows: [], selectedWorkflowId: null } } as unknown as CustomProviderConfig;
  const save = vi.spyOn(useCustomProvidersStore.getState(), 'importComfyWorkflows').mockResolvedValue();
  json.mockImplementation(async (path: string) => {
    if (path.startsWith('/userdata?')) return ['video.json', 'compare.json'];
    if (path.endsWith('compare.json')) return { nodes: [{ id: 1, type: 'GH_ImageVideoComparer' }], links: [] };
    if (path === '/object_info') return {
      LoadVideo: { input: { required: { file: ['COMBO', { options: ['source.mp4'] }] } } },
      GetVideoComponents: { input: {} }, SaveVideo: { input: {} },
      MiniMaxH3ReferenceToVideo: { input: { optional: { ref_videos: ['COMFY_AUTOGROW_V3', { template: { min: 0 } }] } } },
    };
    return {
      '1': { class_type: 'LoadVideo', inputs: { file: '' } },
      '2': { class_type: 'GetVideoComponents', inputs: { video: ['1', 0] } },
      '3': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: '', 'ref_videos.ref_video_0': ['2', 0] } },
      '4': { class_type: 'SaveVideo', inputs: { video: ['3', 0] } },
    };
  });
  render(<ComfyWorkflowManager provider={provider} onEdit={() => {}} />);
  fireEvent.click(screen.getByText('ui.comfy.scan'));
  await screen.findByText('compare.json');
  fireEvent.change(screen.getByLabelText('ui.comfy.scanCategory'), { target: { value: 'scanVideoGen' } });
  expect(screen.queryByText('compare.json')).toBeNull();
  const choice = () => screen.getByRole('combobox', { name: /scanVideoLabel/ });
  fireEvent.change(choice(), { target: { value: ':skip' } });
  fireEvent.click(screen.getByText('ui.comfy.scanAll'));
  fireEvent.click(screen.getByText('ui.comfy.scanReset'));
  expect(screen.getByText('ui.comfy.scanImport').closest('button')?.disabled).toBe(true);
  fireEvent.change(choice(), { target: { value: 'source.mp4' } });
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('ui.comfy.scanAll'));
  fireEvent.click(screen.getByText('ui.comfy.scanImport'));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][1][0].config.workflow['1'].inputs).toEqual({ file: 'source.mp4' });
});
