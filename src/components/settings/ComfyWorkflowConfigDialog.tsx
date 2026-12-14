import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, Plus, SearchCheck, Sparkles, Trash2, Unlink } from 'lucide-react';
import { UiBadge, UiButton, UiIconButton, UiInput, UiModal, UiSegmented, UiSelect } from '@/components/ui';
import { useCustomProvidersStore, type CustomProviderConfig } from '@/stores/customProvidersStore';
import { comfyWorkflowConfigSchema, comfyWorkflowDefinitionSchema, type ComfyUIWorkflowDefinition } from '@/features/channels/application/comfyWorkflows';
import { cloneWorkflow } from '@/features/channels/adapters/comfyui/workflow';
import {
  describeGraphNode, detectLoraSlots, findBaseModelNode, insertLoraLoaderNode, listBindingCandidates,
  readLoraNodeDefaults, removeLoraLoaderNode, writeLoraNodeDefaults,
  type BindingCandidate, type BindingCandidates,
} from '@/features/channels/application/comfyWorkflowGraph';
import { useLoraLibraryStore } from '@/features/channels/store/loraLibraryStore';
import { loraLibraryKey } from '@/features/channels/application/loraSync';
import { baseModelMismatch, modelFamily } from '@/features/channels/application/loraNaming';
import { loraLabel, type LoraEntry } from '@/features/channels/application/loraCatalog';
import { referenceLimits } from '@/features/channels/application/comfyImageSlots';
import { preflightComfyUIWorkflow } from '@/features/channels/adapters/comfyui/preflight';
import { createComfyProviderTransport } from '@/features/canvas/infrastructure/comfyProviderTransport';
import { suggestComfyUIBindings, suggestComfyUIOutputNodes } from '@/features/canvas/infrastructure/comfyuiGateway';

type Json = Record<string, unknown>;
type Graph = Record<string, Json>;
type Config = ComfyUIWorkflowDefinition['config'];
type Bindings = NonNullable<Config['bindings']>;
type LoraSlot = NonNullable<Bindings['loras']>[number];
type ScalarRole = keyof Omit<BindingCandidates, 'images' | 'outputs'>;

const CORE_ROLES: { key: ScalarRole; label: string }[] = [
  { key: 'prompt', label: 'cfgPrompt' },
  { key: 'seed', label: 'cfgSeed' },
  { key: 'width', label: 'cfgWidth' },
  { key: 'height', label: 'cfgHeight' },
  { key: 'duration', label: 'cfgDuration' },
  { key: 'resolution', label: 'cfgResolution' },
  { key: 'aspectRatio', label: 'cfgAspectRatio' },
];

const EMPTY_ENTRIES: LoraEntry[] = [];
const CAPABILITY_PRESETS = ['camera-angle', 'character', 'style', 'speed'];
const JSON_TEXTAREA_CLASS = 'mt-1 h-48 w-full rounded-md border border-line bg-bg/40 p-2 font-mono text-xs leading-5';

interface Snapshot {
  graph: Graph;
  bindings: Bindings;
  outputIds: string[];
}

function candidateKey(candidate: BindingCandidate): string {
  return `${candidate.nodeId}:${candidate.input}`;
}

function candidateOptions(
  candidates: BindingCandidate[],
  graph: Graph,
  t: (key: string) => string,
  current?: string,
): { value: string; label: string }[] {
  const options = [
    { value: '', label: t('ui.comfy.cfgUnbound') },
    ...candidates.map((candidate) => ({ value: candidateKey(candidate), label: candidate.label })),
  ];
  if (current && !options.some((option) => option.value === current)) {
    const [nodeId, input] = current.split(':');
    options.splice(1, 0, { value: current, label: describeGraphNode(graph, nodeId, input) });
  }
  return options;
}

/**
 * Graphical configuration for one saved workflow: parameter roles pick nodes from
 * dropdowns, reference slots & autogrow capacity are visual, LoRA slots let the user
 * insert/remove loaders and pick default LoRAs/tags without touching JSON, and raw JSON
 * remains collapsed under Advanced as a fallback.
 */
export function ComfyWorkflowConfigDialog({ provider, workflow, onClose, onSaved }: {
  provider: CustomProviderConfig;
  workflow: ComfyUIWorkflowDefinition;
  onClose(): void;
  onSaved?(): void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(workflow.name);
  const [mediaType, setMediaType] = useState<'image' | 'video'>(workflow.mediaType);
  const [graph, setGraph] = useState<Graph>(() => structuredClone(workflow.config.workflow as Graph));
  const [bindings, setBindings] = useState<Bindings>(() => structuredClone(workflow.config.bindings ?? {}));
  const [outputIds, setOutputIds] = useState<string[]>(() => [...(workflow.config.outputNodeIds ?? [])]);
  const [jsonDirty, setJsonDirty] = useState(false);
  const [workflowText, setWorkflowText] = useState(() => JSON.stringify(graph, null, 2));
  const [bindingsText, setBindingsText] = useState(() => JSON.stringify(bindings, null, 2));
  const [outputsText, setOutputsText] = useState(() => JSON.stringify(outputIds, null, 2));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [limits, setLimits] = useState(workflow.config.referenceLimits);
  const [detectingCap, setDetectingCap] = useState(false);
  const [saving, setSaving] = useState(false);

  const candidates = useMemo<BindingCandidates>(() => listBindingCandidates(graph), [graph]);
  const entries = useLoraLibraryStore((state) => state.libraries[loraLibraryKey(provider.baseUrl)]?.entries ?? EMPTY_ENTRIES);
  const allTags = useMemo(
    () => [...new Set([...CAPABILITY_PRESETS, ...entries.flatMap((entry) => entry.tags)])].filter(Boolean),
    [entries],
  );
  const baseModel = useMemo(() => findBaseModelNode(graph), [graph]);
  const baseFamily = baseModel ? modelFamily(baseModel.file) : undefined;

  const sortedLoraEntries = useMemo(() => {
    if (!baseModel) return entries;
    return [...entries].sort((a, b) => {
      const aMismatch = baseModelMismatch(baseModel.file, a.baseModel) ? 1 : 0;
      const bMismatch = baseModelMismatch(baseModel.file, b.baseModel) ? 1 : 0;
      return aMismatch - bMismatch;
    });
  }, [entries, baseModel]);

  const syncJson = (snapshot: Snapshot) => {
    setWorkflowText(JSON.stringify(snapshot.graph, null, 2));
    setBindingsText(JSON.stringify(snapshot.bindings, null, 2));
    setOutputsText(JSON.stringify(snapshot.outputIds, null, 2));
  };

  /** Fold manual JSON edits into state before a graphical mutation so nothing is lost. */
  const snapshotWithJson = (): Snapshot | null => {
    if (!jsonDirty) return { graph, bindings, outputIds };
    try {
      const nextGraph = JSON.parse(workflowText) as Graph;
      const nextBindings = JSON.parse(bindingsText || '{}') as Bindings;
      const nextOutputs = JSON.parse(outputsText || '[]');
      if (!Array.isArray(nextOutputs) || nextOutputs.some((entry) => typeof entry !== 'string' || !entry.trim())) {
        throw new Error(t('settings.customProviders.workbench.errors.comfyOutputs'));
      }
      comfyWorkflowConfigSchema.parse({ workflow: nextGraph, bindings: nextBindings, outputNodeIds: nextOutputs });
      cloneWorkflow(nextGraph);
      setGraph(nextGraph);
      setBindings(nextBindings);
      setOutputIds(nextOutputs);
      setJsonDirty(false);
      return { graph: nextGraph, bindings: nextBindings, outputIds: nextOutputs };
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return null;
    }
  };

  const commit = (snapshot: Snapshot) => {
    setGraph(snapshot.graph);
    setBindings(snapshot.bindings);
    setOutputIds(snapshot.outputIds);
    syncJson(snapshot);
  };

  const bindingValue = (role: ScalarRole): string => {
    const binding = bindings[role];
    return binding ? `${binding.nodeId}:${binding.input}` : '';
  };

  const setBindingRole = (role: ScalarRole, value: string) => {
    const snapshot = snapshotWithJson();
    if (!snapshot) return;
    const next = { ...snapshot.bindings } as Bindings;
    if (value) {
      const [nodeId, input] = value.split(':');
      next[role] = { nodeId, input };
    } else {
      delete next[role];
    }
    commit({ ...snapshot, bindings: next });
  };

  const handleAutoDetect = () => {
    const snapshot = snapshotWithJson();
    if (!snapshot) return;
    const suggested = suggestComfyUIBindings(snapshot.graph);
    const loras = detectLoraSlots(snapshot.graph);
    const outputs = suggestComfyUIOutputNodes(snapshot.graph);
    const nextBindings: Bindings = {
      ...suggested,
      ...(snapshot.bindings.maxImages ? { maxImages: snapshot.bindings.maxImages } : {}),
      ...(snapshot.bindings.loras?.length ? { loras: snapshot.bindings.loras } : loras.length ? { loras } : {}),
    };
    commit({
      graph: snapshot.graph,
      bindings: nextBindings,
      outputIds: outputs.length ? outputs : snapshot.outputIds,
    });
    setError('');
  };

  const handlePreflight = async () => {
    const snapshot = snapshotWithJson();
    if (!snapshot) return;
    setChecking(true);
    setNotice(null);
    setError('');
    try {
      const transport = createComfyProviderTransport(provider);
      const info = await transport.json('/object_info', 'GET');
      const result = preflightComfyUIWorkflow(info, snapshot.graph);
      setNotice({
        ok: result.ok,
        text: result.ok
          ? t('ui.comfy.cfgPreflightOk')
          : t('ui.comfy.missingDependencies', {
            nodes: result.missingNodeClasses.map((item) => item.classType).join(', ') || '—',
            models: result.missingModelFiles.map((item) => item.filename).join(', ') || '—',
          }),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setChecking(false);
    }
  };

  const handleDetectCapacity = async () => {
    const snapshot = snapshotWithJson();
    if (!snapshot) return;
    setDetectingCap(true);
    setError('');
    setNotice(null);
    try {
      const transport = createComfyProviderTransport(provider);
      const info = await transport.json('/object_info', 'GET');
      const detected = referenceLimits(info, snapshot.graph);
      const capacity = detected?.images.max;
      if (!capacity) {
        setError(t('ui.comfy.expandUnsupported'));
        return;
      }
      setLimits(detected);
      commit({
        ...snapshot,
        bindings: { ...snapshot.bindings, maxImages: capacity },
      });
      setNotice({ ok: true, text: t('ui.comfy.cfgCapacityDetected', { count: capacity }) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDetectingCap(false);
    }
  };

  const addLoraNode = () => {
    const snapshot = snapshotWithJson();
    if (!snapshot) return;
    try {
      const base = findBaseModelNode(snapshot.graph);
      const family = base ? modelFamily(base.file) : undefined;
      const sameFamily = family ? entries.filter((entry) => modelFamily(entry.baseModel) === family) : [];
      const defaultLoraFile = (sameFamily[0] ?? entries[0])?.file ?? '';
      const inserted = insertLoraLoaderNode(snapshot.graph, { defaultLoraFile, baseNodeId: base?.nodeId });
      const slot: LoraSlot = { nodeId: inserted.nodeId, nameInput: 'lora_name', strengthInput: 'strength_model' };
      commit({
        graph: inserted.workflow,
        bindings: { ...snapshot.bindings, loras: [...(snapshot.bindings.loras ?? []), slot] } as Bindings,
        outputIds: snapshot.outputIds,
      });
      setError('');
      if (!entries.length) setNotice({ ok: false, text: t('ui.comfy.cfgLoraEmpty') });
    } catch {
      setError(t('ui.comfy.cfgNoModelWire'));
    }
  };

  const bindExistingLora = (value: string) => {
    const snapshot = snapshotWithJson();
    if (!value || !snapshot) return;
    const [nodeId] = value.split(':');
    const detected = detectLoraSlots(snapshot.graph).find((slot) => slot.nodeId === nodeId);
    if (!detected) return;
    commit({ ...snapshot, bindings: { ...snapshot.bindings, loras: [...(snapshot.bindings.loras ?? []), detected] } as Bindings });
  };

  const patchLoraSlots = (snapshot: Snapshot, slots: LoraSlot[], nextGraph = snapshot.graph) => {
    const nextBindings = { ...snapshot.bindings, ...(slots.length ? { loras: slots } : { loras: undefined }) } as Bindings;
    if (!slots.length) delete nextBindings.loras;
    commit({ ...snapshot, graph: nextGraph, bindings: nextBindings });
  };

  const unbindLoraSlot = (index: number) => {
    const snapshot = snapshotWithJson();
    if (!snapshot) return;
    const next = [...(snapshot.bindings.loras ?? [])];
    next.splice(index, 1);
    patchLoraSlots(snapshot, next);
  };

  const removeLoraSlotAndNode = (index: number) => {
    const snapshot = snapshotWithJson();
    if (!snapshot) return;
    const slot = snapshot.bindings.loras?.[index];
    if (!slot) return;
    const removed = removeLoraLoaderNode(snapshot.graph, slot.nodeId);
    const next = [...(snapshot.bindings.loras ?? [])];
    next.splice(index, 1);
    patchLoraSlots(snapshot, next, removed.removed ? removed.workflow : snapshot.graph);
  };

  const setLoraCapability = (index: number, capability: string) => {
    const snapshot = snapshotWithJson();
    if (!snapshot) return;
    const next = [...(snapshot.bindings.loras ?? [])];
    next[index] = { ...next[index], ...(capability ? { capability } : { capability: undefined }) } as LoraSlot;
    patchLoraSlots(snapshot, next);
  };

  const setLoraDefault = (slot: LoraSlot, patch: { name?: string; strength?: number }) => {
    const snapshot = snapshotWithJson();
    if (!snapshot) return;
    const nextGraph = writeLoraNodeDefaults(snapshot.graph, slot, patch);
    commit({ ...snapshot, graph: nextGraph });
  };

  const visibleRoles = CORE_ROLES.filter((role) => {
    if (role.key === 'prompt' || role.key === 'seed' || role.key === 'width' || role.key === 'height') return true;
    if (role.key === 'duration') return mediaType === 'video' || Boolean(bindings.duration) || candidates.duration.length > 0;
    return Boolean(bindings[role.key]) || candidates[role.key].length > 0;
  });

  const boundImageKeys = new Set((bindings.images ?? []).map((binding) => `${binding.nodeId}:${binding.input}`));
  const unboundLoras = detectLoraSlots(graph).filter((slot) => !(bindings.loras ?? []).some((existing) => existing.nodeId === slot.nodeId));

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const snapshot = snapshotWithJson();
      if (!snapshot) { setSaving(false); return; }
      const parsed = comfyWorkflowDefinitionSchema.safeParse({
        ...workflow,
        name: name.trim() || workflow.name,
        mediaType,
        config: { ...workflow.config, referenceLimits: limits, workflow: snapshot.graph, bindings: snapshot.bindings, outputNodeIds: snapshot.outputIds },
      });
      if (!parsed.success) throw new Error(parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '));
      await useCustomProvidersStore.getState().updateComfyWorkflow(provider.id, workflow.id, {
        name: parsed.data.name,
        mediaType: parsed.data.mediaType,
        config: parsed.data.config,
      });
      onSaved?.();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const renderSelect = (
    options: { value: string; label: string; disabled?: boolean }[],
    value: string,
    onChange: (value: string) => void,
    ariaLabel?: string,
  ) => (
    <UiSelect className="mt-1 h-8 w-full text-xs" aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.value || '__unbound__'} value={option.value} disabled={option.disabled}>
          {option.label}
        </option>
      ))}
    </UiSelect>
  );

  return (
    <UiModal
      isOpen
      title={t('ui.comfy.cfgTitle', { name: workflow.name })}
      description={t('ui.comfy.cfgHint')}
      onClose={onClose}
      widthClassName="w-[min(920px,calc(100vw-48px))]"
      footer={(
        <>
          <UiButton type="button" variant="ghost" size="sm" icon={<Sparkles />} onClick={handleAutoDetect}>
            {t('ui.comfy.cfgAutoDetect')}
          </UiButton>
          <UiButton type="button" variant="secondary" size="sm" icon={<SearchCheck />} loading={checking} onClick={() => void handlePreflight()}>
            {t('ui.comfy.cfgPreflight')}
          </UiButton>
          <div className="ml-auto flex items-center gap-2">
            <UiButton type="button" variant="ghost" onClick={onClose}>{t('common.cancel')}</UiButton>
            <UiButton type="button" variant="primary" loading={saving} onClick={() => void save()}>{t('common.save')}</UiButton>
          </div>
        </>
      )}
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
          <label className="block text-xs font-medium text-text-muted">
            {t('ui.comfy.cfgName')}
            <UiInput className="mt-1 h-8" value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <div className="block text-xs font-medium text-text-muted">
            <span className="mb-1 block">{t('ui.comfy.cfgMediaType')}</span>
            <UiSegmented
              size="sm"
              value={mediaType}
              onChange={setMediaType}
              options={[
                { value: 'image', label: t('rework.image') },
                { value: 'video', label: t('rework.video') },
              ]}
            />
          </div>
          <label className="block text-xs font-medium text-text-muted">
            {t('ui.comfy.cfgOutput')}
            {renderSelect(
              candidateOptions(candidates.outputs, graph, t, outputIds[0] ? `${outputIds[0]}:output` : ''),
              outputIds[0] ? `${outputIds[0]}:output` : '',
              (value) => {
                const snapshot = snapshotWithJson();
                if (!snapshot) return;
                const nodeId = value.split(':')[0];
                const next = nodeId ? [nodeId, ...snapshot.outputIds.slice(1).filter((id) => id !== nodeId)] : [];
                commit({ ...snapshot, outputIds: next });
              },
            )}
          </label>
        </div>

        <section className="rounded-xl border border-line bg-surface p-3.5">
          <h4 className="text-xs font-semibold text-text-dark">{t('ui.comfy.cfgRoles')}</h4>
          <div className="mt-2.5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {visibleRoles.map((role) => {
              const current = bindingValue(role.key);
              return (
                <label key={role.key} className="block text-xs font-medium text-text-muted">
                  <span className="flex items-center justify-between gap-2">
                    <span>{t(`ui.comfy.${role.label}`)}</span>
                    <span className={`h-1.5 w-1.5 rounded-full ${current ? 'bg-success' : 'bg-border'}`} />
                  </span>
                  {renderSelect(
                    candidateOptions(candidates[role.key], graph, t, current),
                    current,
                    (value) => setBindingRole(role.key, value),
                  )}
                </label>
              );
            })}
          </div>
        </section>

        <section className="rounded-xl border border-line bg-surface p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-xs font-semibold text-text-dark">{t('ui.comfy.cfgRefs')}</h4>
            <div className="w-56">
              {renderSelect(
                [
                  { value: '', label: t('ui.comfy.cfgAddRef') },
                  ...candidates.images
                    .filter((candidate) => !boundImageKeys.has(candidateKey(candidate)))
                    .map((candidate) => ({ value: candidateKey(candidate), label: candidate.label })),
                ],
                '',
                (value) => {
                  const snapshot = snapshotWithJson();
                  if (!value || !snapshot) return;
                  const [nodeId, input] = value.split(':');
                  commit({ ...snapshot, bindings: { ...snapshot.bindings, images: [...(snapshot.bindings.images ?? []), { nodeId, input }] } as Bindings });
                },
              )}
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-xs text-text-muted">
                {t('ui.comfy.cfgMaxImages')}
                <UiInput
                  type="number"
                  min={0}
                  className="h-8 w-18 text-xs"
                  value={bindings.maxImages ?? 0}
                  onChange={(event) => {
                    const snapshot = snapshotWithJson();
                    if (!snapshot) return;
                    const count = Math.max(0, Number(event.target.value) || 0);
                    const nextBindings = { ...snapshot.bindings } as Bindings;
                    if (count) nextBindings.maxImages = count; else delete nextBindings.maxImages;
                    commit({ ...snapshot, bindings: nextBindings });
                  }}
                />
              </label>
              <UiButton type="button" size="sm" variant="ghost" loading={detectingCap} onClick={() => void handleDetectCapacity()}>
                {t('ui.comfy.cfgDetectCapacity')}
              </UiButton>
            </div>
          </div>

          <ul className="mt-2.5 space-y-1.5">
            {(bindings.images ?? []).map((binding, index) => (
              <li key={`${binding.nodeId}:${binding.input}`} className="flex items-center gap-2 rounded-lg bg-raised px-2.5 py-1.5 text-xs">
                <UiBadge tone="neutral">#{index + 1}</UiBadge>
                <span className="min-w-0 flex-1 truncate font-mono text-text-dark">
                  {describeGraphNode(graph, binding.nodeId, binding.input)}
                </span>
                <UiIconButton
                  size="sm"
                  title={t('common.delete')}
                  onClick={() => {
                    const snapshot = snapshotWithJson();
                    if (!snapshot) return;
                    const nextImages = (snapshot.bindings.images ?? []).filter((_, i) => i !== index);
                    const nextBindings = { ...snapshot.bindings, images: nextImages } as Bindings;
                    if (!nextImages.length) delete nextBindings.images;
                    commit({ ...snapshot, bindings: nextBindings });
                  }}
                >
                  <Trash2 />
                </UiIconButton>
              </li>
            ))}
            {!(bindings.images ?? []).length && <li className="text-xs text-text-subtle">{t('ui.comfy.cfgRefsEmpty')}</li>}
          </ul>
        </section>

        <section className="rounded-xl border border-line bg-surface p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <div>
              <h4 className="text-xs font-semibold text-text-dark">{t('ui.comfy.cfgLora')}</h4>
              <p className="mt-0.5 text-[11px] text-text-muted">{t('ui.comfy.cfgLoraHint')}</p>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {unboundLoras.length > 0 && (
                <div className="w-48">
                  {renderSelect(
                    [
                      { value: '', label: t('ui.comfy.cfgLoraBindExisting') },
                      ...unboundLoras.map((slot) => ({
                        value: slot.nodeId,
                        label: describeGraphNode(graph, slot.nodeId),
                      })),
                    ],
                    '',
                    bindExistingLora,
                  )}
                </div>
              )}
              <UiButton type="button" size="sm" variant="secondary" icon={<Plus />} onClick={addLoraNode}>
                {t('ui.comfy.cfgLoraAdd')}
              </UiButton>
            </div>
          </div>

          <ul className="mt-3 space-y-2.5">
            {(bindings.loras ?? []).map((slot, index) => {
              const defaults = readLoraNodeDefaults(graph, slot);
              const customTag = slot.capability && !allTags.includes(slot.capability) ? [slot.capability] : [];
              const customFileInGraph = defaults.name && !sortedLoraEntries.some((entry) => entry.file === defaults.name);
              return (
                <li key={`${slot.nodeId}:${slot.nameInput}`} className="space-y-2.5 rounded-lg border border-line bg-raised/70 p-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-medium text-text-dark">{describeGraphNode(graph, slot.nodeId)}</span>
                    {baseFamily && <UiBadge tone="neutral">{baseFamily}</UiBadge>}
                    <div className="ml-auto flex items-center gap-1">
                      <UiButton type="button" size="sm" variant="ghost" icon={<Unlink />} onClick={() => unbindLoraSlot(index)}>
                        {t('ui.comfy.cfgLoraUnbind')}
                      </UiButton>
                      <UiButton type="button" size="sm" variant="ghost" icon={<Trash2 />} onClick={() => removeLoraSlotAndNode(index)}>
                        {t('ui.comfy.cfgLoraRemoveNode')}
                      </UiButton>
                    </div>
                  </div>

                  <div className="grid gap-2.5 sm:grid-cols-[1fr_1.4fr_auto]">
                    <label className="block text-[11px] font-medium text-text-muted">
                      {t('ui.comfy.cfgLoraCapability')}
                      {renderSelect(
                        [
                          { value: '', label: t('ui.comfy.cfgLoraNone') },
                          ...allTags.map((tag) => ({ value: tag, label: tag })),
                          ...customTag.map((tag) => ({ value: tag, label: tag })),
                        ],
                        slot.capability ?? '',
                        (value) => setLoraCapability(index, value),
                      )}
                    </label>

                    <label className="block text-[11px] font-medium text-text-muted">
                      {t('ui.comfy.cfgLoraDefaultFile')}
                      {renderSelect(
                        [
                          { value: '', label: t('ui.comfy.cfgLoraKeepGraph') },
                          ...(customFileInGraph ? [{ value: defaults.name, label: defaults.name }] : []),
                          ...sortedLoraEntries.map((entry) => {
                            const mismatch = baseModel ? baseModelMismatch(baseModel.file, entry.baseModel) : undefined;
                            const label = loraLabel(entry);
                            return {
                              value: entry.file,
                              label: mismatch ? `${label} · ${t('ui.comfy.loraBlocked')}` : label,
                              disabled: Boolean(mismatch),
                            };
                          }),
                        ],
                        defaults.name,
                        (value) => setLoraDefault(slot, { name: value }),
                      )}
                    </label>

                    {slot.strengthInput && (
                      <label className="block text-[11px] font-medium text-text-muted">
                        {t('ui.comfy.cfgLoraDefaultStrength')}
                        <UiInput
                          type="number"
                          min={0}
                          max={2}
                          step={0.05}
                          className="mt-1 h-8 w-20 text-xs"
                          value={defaults.strength}
                          onChange={(event) => setLoraDefault(slot, { strength: Number(event.target.value) || 0 })}
                        />
                      </label>
                    )}
                  </div>
                </li>
              );
            })}
            {!(bindings.loras ?? []).length && <li className="text-xs text-text-subtle">{t('ui.comfy.cfgLoraEmptyList')}</li>}
          </ul>
        </section>

        {notice && (
          <div
            role="status"
            className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-5 ${
              notice.ok ? 'border-success/25 bg-success/8 text-success' : 'border-warning/25 bg-warning/8 text-warning'
            }`}
          >
            {notice.ok && <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            <span>{notice.text}</span>
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-lg border border-danger/25 bg-danger/8 px-3 py-2 text-xs leading-5 text-danger">
            {error}
          </p>
        )}

        <details className="rounded-xl border border-line px-3.5 py-2.5">
          <summary className="cursor-pointer text-xs font-medium text-text-muted">{t('ui.comfy.cfgAdvanced')}</summary>
          <div className="mt-3 space-y-3">
            <label className="block text-xs font-medium text-text-muted">
              {t('settings.customProviders.workbench.fields.comfyWorkflow')}
              <textarea
                className={JSON_TEXTAREA_CLASS}
                value={workflowText}
                spellCheck={false}
                onChange={(event) => { setJsonDirty(true); setWorkflowText(event.target.value); }}
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-text-muted">
                {t('settings.customProviders.workbench.fields.comfyBindings')}
                <textarea
                  className={JSON_TEXTAREA_CLASS}
                  value={bindingsText}
                  spellCheck={false}
                  onChange={(event) => { setJsonDirty(true); setBindingsText(event.target.value); }}
                />
              </label>
              <label className="block text-xs font-medium text-text-muted">
                {t('settings.customProviders.workbench.fields.comfyOutputs')}
                <textarea
                  className={JSON_TEXTAREA_CLASS}
                  value={outputsText}
                  spellCheck={false}
                  onChange={(event) => { setJsonDirty(true); setOutputsText(event.target.value); }}
                />
              </label>
            </div>
          </div>
        </details>
      </div>
    </UiModal>
  );
}
