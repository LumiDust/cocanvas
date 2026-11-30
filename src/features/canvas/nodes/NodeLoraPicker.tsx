import { useTranslation } from 'react-i18next';
import { useCanvasStore } from '@/stores/canvasStore';
import { useCustomProvidersStore } from '@/stores/customProvidersStore';
import { useLoraLibraryStore } from '@/features/channels/store/loraLibraryStore';
import { loraLibraryKey } from '@/features/channels/application/loraSync';
import { readComfyUIWorkflows } from '@/features/channels/application/comfyWorkflows';
import { LoraPicker, type LoraChoice } from '@/components/settings/LoraPicker';

function workflowBaseName(providerId: string, workflowId: string): string | undefined {
  const provider = useCustomProvidersStore.getState().providers.find((item) => item.id === providerId);
  if (!provider) return undefined;
  try {
    const workflow = readComfyUIWorkflows(provider).workflows.find((entry) => entry.id === workflowId)?.config.workflow;
    if (!workflow) return undefined;
    for (const node of Object.values(workflow)) {
      const inputs = (node as { inputs?: Record<string, unknown> }).inputs;
      const value = inputs?.unet_name ?? inputs?.ckpt_name;
      if (typeof value === 'string') return value;
    }
  } catch { return undefined; }
  return undefined;
}

/**
 * LoRA choice for one canvas node. Reads the provider library itself so callers only pass the ids.
 * Writes to data.extraParams.loras, which the ComfyUI request path forwards unchanged.
 */
export function NodeLoraPicker({ nodeId, modelId }: { nodeId: string; modelId: string | undefined }) {
  const { t } = useTranslation();
  const modelConfig = useCanvasStore((state) => state.nodes.find((node) => node.id === nodeId)?.data.modelConfig as { extraParams?: Record<string, unknown> } | undefined);
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const libraries = useLoraLibraryStore((state) => state.libraries);

  const [, providerId, workflowId] = /^custom:([^:]+):(.+)$/.exec(modelId ?? '') ?? [];
  if (!providerId || !workflowId) return null;
  const provider = useCustomProvidersStore((state) => state.providers.find((item) => item.id === providerId));
  if (!provider || provider.apiStyle !== 'comfyui') return null;
  const entries = libraries[loraLibraryKey(provider.baseUrl)]?.entries ?? [];
  if (!entries.length) return null;

  const extraParams = modelConfig?.extraParams;
  const current = extraParams?.loras as Record<string, LoraChoice> | undefined;
  const chosen = current?.['camera-angle'];
  const capability = 'camera-angle';

  return <div className="flex items-center gap-1" title={t('ui.comfy.loraLibrary')}>
    <LoraPicker
      entries={entries}
      workflowModel={workflowBaseName(providerId, workflowId)}
      capability={capability}
      value={chosen}
      onChange={(next) => updateNodeData(nodeId, {
        modelConfig: { ...(modelConfig ?? {}), extraParams: { ...(extraParams ?? {}), loras: next ? { ...(current ?? {}), [capability]: next } : undefined } },
      })}
    />
  </div>;
}
