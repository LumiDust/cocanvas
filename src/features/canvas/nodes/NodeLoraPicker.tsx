import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCanvasStore } from '@/stores/canvasStore';
import { useCustomProvidersStore } from '@/stores/customProvidersStore';
import { useLoraLibraryStore } from '@/features/channels/store/loraLibraryStore';
import { loraLibraryKey, syncProviderLoras } from '@/features/channels/application/loraSync';
import { readComfyUIWorkflows } from '@/features/channels/application/comfyWorkflows';
import { declaredLoraSlots, isLoraDisabled, readLoraChoice, restoreLoraChoice, writeLoraChoice } from '@/features/channels/application/loraBinding';
import { LoraPicker } from '@/components/settings/LoraPicker';
import { AUTO_LORA, autoLoraKeys, nodeControls } from '@/features/channels/application/comfyNodeControls';
import { readLoraNodeDefaults } from '@/features/channels/application/comfyWorkflowGraph';
import { createComfyProviderTransport } from '@/features/canvas/infrastructure/comfyProviderTransport';
import { UiModal, UiButton } from '@/components/ui';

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

  const [draft, setDraft] = useState<Record<string, unknown> | null>(null);
  const [rows, setRows] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controls = useMemo(() => config && nodeControls(config.workflow, config.bindings?.loras), [config]);
  if (!provider || !config || !controls) return null;

  const { automatic, scheduler, base } = controls;
  const fixed = declaredLoraSlots(controls.slots);
  const slots = [...fixed, ...rows.map(key => ({ key, nodeId: '', capability: undefined }))];
  const key = loraLibraryKey(provider.baseUrl);
  const entries = libraries[key]?.entries ?? [];
  const modelConfig = { ...storedConfig, ...effectiveConfig };
  const extra = modelConfig.extraParams as Record<string, unknown> | undefined;
  const active = autoLoraKeys(extra).filter(key => !fixed.some(slot => slot.key === key));
  const count = fixed.filter(slot => readLoraChoice(extra, slot.key)).length + active.length;
  const hasDisabled = fixed.some(slot => isLoraDisabled(extra, slot.key));
  const allDisabled = fixed.every(slot => isLoraDisabled(draft, slot.key));
  const chosen = slots.flatMap(slot => readLoraChoice(draft ?? undefined, slot.key)?.name ?? []);
  const duplicate = new Set(chosen).size !== chosen.length;
  function toggleSlots(targets: typeof fixed, disabled: boolean) {
    if (!draft) return;
    setDraft(targets.reduce((next, slot) => disabled
      ? writeLoraChoice(next, slot.key, { disabled: true })
      : restoreLoraChoice(next, slot.key), draft));
  }
  function addRow() {
    const index = Math.max(0, ...rows.map(key => Number(key.split('_')[2]) || 0)) + 1;
    setRows([...rows, rows.length ? AUTO_LORA + '_' + index : AUTO_LORA]);
  }
  const steps = scheduler ? (config.workflow[scheduler].inputs as Record<string, unknown>).steps : undefined;

  async function sync() {
    if (!provider) return;
    setBusy(true);
    setError('');
    try {
      const transport = createComfyProviderTransport(provider);
      await syncProviderLoras(key, () => transport.json('/models/loras', 'GET'),
        file => transport.json('/view_metadata/loras?filename=' + encodeURIComponent(file), 'GET'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  }

  return <>
    <button type="button" className="composer-chip composer-chip--utility nodrag nopan"
      data-active={count > 0 || hasDisabled || extra?.comfySteps !== undefined || undefined} title={t('ui.comfy.nodeSettings')}
      onClick={() => { setError(''); setRows(active.length ? active : automatic && !fixed.length ? [AUTO_LORA] : []); setDraft({ ...extra }); }}>
      LoRA{count ? ' · ' + count : ''}
    </button>
    {draft && <UiModal isOpen title={t('ui.comfy.nodeSettings')} description={base?.file}
      onClose={() => setDraft(null)} widthClassName="w-[min(460px,calc(100vw-32px))]"
      footer={<div className="flex w-full justify-end gap-2">
        <UiButton variant="ghost" onClick={() => setDraft(null)}>{t('common.cancel')}</UiButton>
        <UiButton variant="primary" disabled={busy || duplicate} onClick={() => {
          updateNodeData(nodeId, { modelConfig: { ...modelConfig, extraParams: draft } });
          setDraft(null);
        }}>{t('common.save')}</UiButton>
      </div>}>
      <div className="nodrag nopan nowheel ui-scrollbar max-h-[55vh] overflow-y-auto space-y-4 text-xs" onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
        <div className="flex items-center justify-between">
          <strong>{t('ui.comfy.loraLibrary')} · {entries.length}</strong>
          <UiButton size="sm" variant="secondary" loading={busy} onClick={() => void sync()}>{t('ui.comfy.loraRefresh')}</UiButton>
        </div>
        {error && <p role="alert" className="text-danger">{error}</p>}
        <p className="text-text-muted">{t(!slots.length && !automatic ? 'ui.comfy.manualSlot' : !entries.length
          ? 'ui.comfy.syncHint' : !fixed.length ? 'ui.comfy.autoSlot' : 'ui.comfy.savedSlots')}</p>
        {fixed.length > 1 && <div className="flex justify-end">
          <UiButton size="sm" variant="secondary" onClick={() => toggleSlots(fixed, !allDisabled)}>
            {t(allDisabled ? 'ui.comfy.restoreAllLoras' : 'ui.comfy.disableAllLoras')}
          </UiButton>
        </div>}
        {duplicate && <p role="alert" className="text-danger">{t('ui.comfy.duplicateLora')}</p>}
        {slots.map((slot, index) => {
          const selected = readLoraChoice(draft, slot.key);
          const binding = controls.slots.find(item => item.nodeId === slot.nodeId);
          const saved = binding && readLoraNodeDefaults(config.workflow, binding);
          const disabled = !!binding && isLoraDisabled(draft, slot.key);
          return <div key={slot.key} className="space-y-2">
            {saved && <div className="flex items-center justify-between gap-2">
              <span className={disabled ? 'break-all text-text-muted line-through' : 'break-all'}>
                #{slot.nodeId} {slot.capability} · {saved.name} × {Number(saved.strength.toFixed(6))}
              </span>
              <button type="button" className="shrink-0 rounded-md border border-line px-2 py-1 hover:bg-surface"
                aria-label={t(disabled ? 'ui.comfy.restoreLora' : 'ui.comfy.disableLora') + ' #' + slot.nodeId}
                onClick={() => toggleSlots([slot], !disabled)}>
                {t(disabled ? 'ui.comfy.restoreLora' : 'ui.comfy.disableLora')}
              </button>
            </div>}
            {!binding && <div className="flex items-center justify-between">
              <span>LoRA {index + 1}</span>
              <button type="button" className="text-text-muted hover:text-danger" onClick={() => {
                setRows(rows.filter(key => key !== slot.key));
                setDraft(writeLoraChoice(draft, slot.key, undefined));
              }}>{t('ui.comfy.removeLora')}</button>
            </div>}
            {!disabled && <LoraPicker entries={entries} workflowModel={base?.file} capability={slot.capability}
              automatic={!binding} adjustable={!binding || !!binding?.strengthInput}
              value={selected ? { name: selected.name, strength: selected.strength ?? 1 } : undefined}
              onChange={next => setDraft(writeLoraChoice(draft, slot.key, next))} />}
          </div>;
        })}
        {automatic && <UiButton size="sm" variant="secondary" onClick={addRow}
          disabled={rows.some(key => !readLoraChoice(draft, key))}>＋ {t('ui.comfy.stackLora')}</UiButton>}
        {scheduler && <label className="flex items-center justify-between border-t border-line pt-3">
          {t('ui.comfy.nodeSteps')} · {String(steps)}
          <input type="number" min={1} max={100} step={1} placeholder={String(steps)}
            className="h-8 w-20 rounded-md border border-line bg-transparent px-2"
            value={typeof draft.comfySteps === 'number' ? draft.comfySteps : ''}
            onChange={event => {
              const next = { ...draft };
              if (!event.target.value) delete next.comfySteps;
              else next.comfySteps = Math.max(1, Math.min(100, Math.round(Number(event.target.value))));
              setDraft(next);
            }} />
        </label>}
      </div>
    </UiModal>}
  </>;
}
