import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useCanvasStore } from '@/stores/canvasStore';
import { useCustomProvidersStore } from '@/stores/customProvidersStore';
import { useLoraLibraryStore } from '@/features/channels/store/loraLibraryStore';
import { loraLibraryKey } from '@/features/channels/application/loraSync';
import { readComfyUIWorkflows } from '@/features/channels/application/comfyWorkflows';
import { declaredLoraSlots, readLoraChoice, writeLoraChoice } from '@/features/channels/application/loraBinding';
import { LoraPicker } from '@/components/settings/LoraPicker';

/** The base model the workflow loads, used to disable LoRAs from another family. */
function workflowBaseName(workflow: Record<string, Record<string, unknown>> | undefined): string | undefined {
  if (!workflow) return undefined;
  for (const node of Object.values(workflow)) {
    const inputs = (node as { inputs?: Record<string, unknown> }).inputs;
    const value = inputs?.unet_name ?? inputs?.ckpt_name;
    if (typeof value === 'string') return value;
  }
  return undefined;
}

/**
 * LoRA choices for one canvas node: one restricted picker per LoRA slot the selected workflow
 * declares. The slot's capability is the selection key, which is exactly what the runtime looks
 * up, so a pick can never be written under a name the graph does not have.
 *
 * `config` is the model config the node is actually running with: a node whose model comes from
 * the catalog fallback has no stored config, and writing only `extraParams` would drop the
 * `entryId` the rest of the node reads.
 *
 * A workflow with no declared slot shows nothing: picking there would be a silent no-op.
 */
export function NodeLoraPicker({ nodeId, modelId, config: effectiveConfig }: {
  nodeId: string;
  modelId: string | undefined;
  config?: Record<string, unknown> | null;
}) {
  const { t } = useTranslation();
  const storedConfig = useCanvasStore((state) => state.nodes.find((node) => node.id === nodeId)?.data.modelConfig as Record<string, unknown> | undefined);
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const libraries = useLoraLibraryStore((state) => state.libraries);

  const [, providerId, workflowId] = /^custom:([^:]+):(.+)$/.exec(modelId ?? '') ?? [];
  const provider = useCustomProvidersStore((state) => state.providers.find((item) => item.id === providerId));

  // Parsing the collection clones the whole graph, so keep it tied to the provider object.
  const config = useMemo(() => {
    if (!provider || provider.apiStyle !== 'comfyui') return undefined;
    try {
      return readComfyUIWorkflows(provider).workflows.find((entry) => entry.id === workflowId)?.config;
    } catch {
      return undefined;
    }
  }, [provider, workflowId]);

  const slots = declaredLoraSlots(config?.bindings?.loras ?? []);
  const entries = libraries[loraLibraryKey(provider?.baseUrl ?? '')]?.entries ?? [];
  if (!slots.length || !entries.length) return null;

  const baseModel = workflowBaseName(config?.workflow);
  const modelConfig = { ...(storedConfig ?? {}), ...(effectiveConfig ?? {}) };
  const extraParams = modelConfig.extraParams as Record<string, unknown> | undefined;
  return <div className="flex items-center gap-1" title={t('ui.comfy.loraLibrary')}>
    {slots.map((slot) => {
      const chosen = readLoraChoice(extraParams, slot.key);
      return (
        <LoraPicker
          key={slot.key}
          entries={entries}
          workflowModel={baseModel}
          capability={slot.capability}
          value={chosen ? { name: chosen.name, strength: chosen.strength ?? 1 } : undefined}
          onChange={(next) => updateNodeData(nodeId, {
            modelConfig: { ...modelConfig, extraParams: writeLoraChoice(extraParams, slot.key, next) },
          })}
        />
      );
    })}
  </div>;
}
