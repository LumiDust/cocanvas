// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { useCustomProvidersStore, type CustomProviderConfig } from '@/stores/customProvidersStore';
import { makeVideoUpscaleTemplate } from '@/features/channels/adapters/comfyui/stockVideoUpscale';
import { CANVAS_NODE_TYPES as types, isAiVideoNode } from '../domain/canvasNodes';
import { resolveNodeDisplayName } from '../domain/nodeDisplay';
import { submitNodeGeneration } from '../application/generation';
import { validateCanvasConnection } from '../application/canvasConnectionRules';
import { AiVideoNode } from '../nodes/AiVideoNode';
import { AddNodeMenu } from './AddNodeMenu';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../ui/SafeNodeToolbar', () => ({ SafeNodeToolbar: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('../ui/NodeFrame', () => ({
  resolveNodeBox: () => ({}),
  NodeFrame: ({ children, title }: { children: ReactNode; title: string }) => <section aria-label={title}>{children}</section>,
}));
vi.mock('../application/generation', () => ({ submitNodeGeneration: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/features/library/application/projectLibraryActions', () => ({ getCanvasHistoryReuseOptions: () => null }));
vi.mock('../ui/GenerationDraftOptionsDialog', () => ({ openGenerationDraftOptionsEditor: vi.fn() }));
vi.mock('@/features/assets/ui/CanvasAssetEditHost', () => ({ openCanvasAssetEditor: vi.fn() }));
vi.mock('@/features/assets/ui/AssetMedia', () => ({ AssetMedia: () => <span aria-hidden="true" /> }));
vi.mock('../composer/useSourceCommands', () => ({ useSourceCommands: () => [], applyComposerPrompt: vi.fn() }));

function menu(source?: string, handleType: 'source' | 'target' = 'source') {
  const persist = vi.fn();
  const view = render(<AddNodeMenu menu={{
    clientX: 40, clientY: 40, flowPosition: { x: 450, y: 0 },
    connection: source ? { nodeId: source, handleType, fromClient: { x: 1, y: 2 } } : undefined,
  }} materialImport={{} as ComponentProps<typeof AddNodeMenu>['materialImport']}
    onPickCanvasAsset={vi.fn()} scheduleCanvasPersist={persist} />);
  return { persist, ...view };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })));
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect(100, 300, 0, 20) });
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
  Element.prototype.scrollIntoView = vi.fn();
  useCanvasStore.setState({ nodes: [], edges: [], revision: 0, selectedNodeId: null, history: { past: [], future: [] }, dragHistorySnapshot: null });
  useCustomProvidersStore.setState({ providers: [] });
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('video variants on the canvas', () => {
  it.each(['continuation', 'upscale'] as const)('creates %s from the video outlet, restores its title and refuses invalid edges', async (task) => {
    const clip = useCanvasStore.getState().addNode(types.video, { x: 0, y: 0 }, { videoUrl: '/source.mp4' });
    const extra = useCanvasStore.getState().addNode(types.video, { x: 0, y: 400 }, { videoUrl: '/extra.mp4' });
    const view = menu(clip);
    const key = 'rework.canvas.nodes.' + task;
    fireEvent.click(screen.getByText(key));
    expect(view.persist).toHaveBeenCalledWith(0);
    view.unmount();
    const { nodes, edges } = useCanvasStore.getState();
    const node = nodes.find(isAiVideoNode)!;
    expect(edges).toMatchObject([{ source: clip, target: node.id }]);
    expect(node.data.videoTask).toBe(task);
    expect(resolveNodeDisplayName(node.type, JSON.parse(JSON.stringify(node.data)))).toBe(task === 'upscale' ? '超分视频' : '接续视频');
    expect(validateCanvasConnection(extra, node.id, nodes, edges).valid).toBe(false);
    const next = menu(node.id, 'target');
    expect(screen.getByText('node.aiVideo.uploadClip')).toBeTruthy();
    expect(screen.queryByText('rework.canvas.nodes.video')).toBeNull();
    next.unmount();
    const props = { id: node.id, data: node.data, selected: true } as ComponentProps<typeof AiVideoNode>;
    render(<AiVideoNode {...props} />);
    expect(screen.getByRole('region', { name: key })).toBeTruthy();
    expect(screen.getByText('node.aiVideo.configureWorkflow')).toBeTruthy();
    await waitFor(() => expect(Boolean(document.querySelector('[contenteditable="true"]'))).toBe(task === 'continuation'));
    fireEvent.click(screen.getByRole('button', { name: key }));
    expect(submitNodeGeneration).not.toHaveBeenCalled();
  });

  it('binds the selected compatible workflow at creation, then submits from the promptless composer', async () => {
    useCustomProvidersStore.setState({ providers: [{
      id: 'local', label: 'Local', models: ['scale'], mediaType: 'video', apiStyle: 'comfyui',
      baseUrl: 'http://127.0.0.1:8188', apiKey: '', supportsWebSearch: false, extraParams: { auth: { mode: 'none' } },
      comfyWorkflows: { version: 1, selectedWorkflowId: 'scale', workflows: [
        { id: 'scale', name: 'UltraSharp', mediaType: 'video', config: makeVideoUpscaleTemplate() },
      ] },
    } as CustomProviderConfig] });
    const clip = useCanvasStore.getState().addNode(types.video, { x: 0, y: 0 }, { videoUrl: '/source.mp4' });
    const view = menu(clip);
    fireEvent.click(screen.getByText('rework.canvas.nodes.upscale'));
    view.unmount();
    const node = useCanvasStore.getState().nodes.find(isAiVideoNode)!;
    expect(node.data.modelConfig?.entryId).toBe('custom:local:scale');
    render(<AiVideoNode {...{ id: node.id, data: node.data, selected: true } as ComponentProps<typeof AiVideoNode>} />);
    expect(document.querySelector('[contenteditable="true"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'rework.canvas.nodes.upscale' }));
    await waitFor(() => expect(submitNodeGeneration).toHaveBeenCalledWith(node.id, {}));
  });

  it('leaves ordinary generation available but does not offer video-only tasks for image connections', () => {
    const source = useCanvasStore.getState().addNode(types.upload, { x: 0, y: 0 }, { imageUrl: '/example.png' });
    menu(source);
    expect(screen.queryByText('rework.canvas.nodes.upscale')).toBeNull();
    expect(screen.queryByText('rework.canvas.nodes.continuation')).toBeNull();
    fireEvent.click(screen.getByText('rework.canvas.nodes.video'));
    expect(useCanvasStore.getState().nodes.find(isAiVideoNode)?.data.videoTask).toBeUndefined();
  });
});
