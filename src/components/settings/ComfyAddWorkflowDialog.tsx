import { useRef, useState } from 'react';
import { CheckCircle2, Download, FileUp, Layers, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UiBadge, UiButton, UiChipButton, UiInput, UiModal, UiSegmented, UiTabs, UiTextArea } from '@/components/ui';
import { useCustomProvidersStore, type CustomProviderConfig } from '@/stores/customProvidersStore';
import { readComfyUIWorkflows, type ComfyUIWorkflowDefinition } from '@/features/channels/application/comfyWorkflows';
import { adaptClipStreamContinuation, videoContinuation } from '@/features/channels/adapters/comfyui/videoContinuation';
import { makeVideoUpscaleTemplate, STOCK_VIDEO_UPSCALE_MODEL, stockVideoUpscale } from '@/features/channels/adapters/comfyui/stockVideoUpscale';
import { inspectSavedWorkflow } from '@/features/channels/application/comfyDiscovery';
import { cloneWorkflow } from '@/features/channels/adapters/comfyui/workflow';
import { detectLoraSlots, inferWorkflowMediaType } from '@/features/channels/application/comfyWorkflowGraph';
import { referenceLimits, referenceCounts, type ReferenceLimits } from '@/features/channels/application/comfyImageSlots';
import { preflightComfyUIWorkflow } from '@/features/channels/adapters/comfyui/preflight';
import { createComfyProviderTransport } from '@/features/canvas/infrastructure/comfyProviderTransport';
import {
  createComfyUIWorkflowTemplate,
  listComfyUICheckpoints,
  suggestComfyUIBindings,
  suggestComfyUIOutputNodes,
  type ComfyUITemplateId,
} from '@/features/canvas/infrastructure/comfyuiGateway';

type Tab = 'import' | 'template';

/**
 * Add a new workflow to an existing ComfyUI connection, either by importing an
 * API-format JSON (with automatic role, media-type and LoRA-slot detection) or
 * from a built-in starter template.
 */
export function ComfyAddWorkflowDialog({ provider, onClose, onCreated }: {
  provider: CustomProviderConfig;
  onClose(): void;
  onCreated?(workflow: ComfyUIWorkflowDefinition, openConfig: boolean): void;
}) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<Tab>('import');

  // Import state
  const [name, setName] = useState('');
  const [mediaType, setMediaType] = useState<'image' | 'video'>('image');
  const [importedGraph, setImportedGraph] = useState<Record<string, Record<string, unknown>> | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [limits, setLimits] = useState<ReferenceLimits>();
  const detectedCapacity = limits?.images.max ?? 0;
  const inspection = useRef(0);
  const [preflightNote, setPreflightNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [checking, setChecking] = useState(false);

  // Template state
  const [templateId, setTemplateId] = useState<ComfyUITemplateId | 'video-upscale'>('text-to-image');
  const [upscaler, setUpscaler] = useState(STOCK_VIDEO_UPSCALE_MODEL);
  const [converting, setConverting] = useState(false);
  const [continuationCopy, setContinuationCopy] = useState(false);
  const [templateName, setTemplateName] = useState(t('ui.comfy.connStarterT2i'));
  const [checkpoint, setCheckpoint] = useState('');
  const [checkpoints, setCheckpoints] = useState<string[]>([]);
  const [loadingCheckpoints, setLoadingCheckpoints] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const inspectImportedGraph = async (graph: Record<string, Record<string, unknown>>) => {
    setChecking(true);
    setPreflightNote(null);
    const revision = ++inspection.current;
    setLimits(undefined);
    try {
      const transport = createComfyProviderTransport(provider);
      const info = await transport.json('/object_info', 'GET');
      if (inspection.current !== revision) return;
      setLimits(referenceLimits(info, graph));
      const preflight = preflightComfyUIWorkflow(info, graph);
      setPreflightNote({
        ok: preflight.ok,
        text: preflight.ok
          ? t('ui.comfy.cfgPreflightOk')
          : t('ui.comfy.missingDependencies', {
            nodes: preflight.missingNodeClasses.map((item) => item.classType).join(', ') || '—',
            models: preflight.missingModelFiles.map((item) => item.filename).join(', ') || '—',
          }),
      });
    } catch {
      // Server may be offline while importing; stay quiet and let user add anyway.
    } finally {
      if (inspection.current === revision) setChecking(false);
    }
  };

  const applyRawWorkflow = async (rawText: string, defaultName?: string) => {
    const revision = ++inspection.current;
    setError('');
    setChecking(false);
    setImportedGraph(null);
    setContinuationCopy(false);
    setConverting(false);
    try {
      const raw = JSON.parse(rawText);
      let parsed: Record<string, Record<string, unknown>>;
      if (Array.isArray(raw?.nodes) && Array.isArray(raw?.links)) {
        setConverting(true);
        // UI graphs depend on the server's widget schema. Only lift the two supported
        // layouts here; the regular discovery dialog handles other UI workflows.
        const transport = createComfyProviderTransport(provider);
        const info = await transport.json('/object_info', 'GET');
        if (inspection.current !== revision) return;
        const inspected = inspectSavedWorkflow(defaultName ?? 'workflow', raw, info as Record<string, unknown>);
        const graph = inspected.workflow?.config.workflow;
        if (inspected.reason !== 'scanReady' || !graph || (!videoContinuation(graph) && !stockVideoUpscale(graph))) {
          throw new Error(t('ui.comfy.videoGraphUnsupported', { reason: t('ui.comfy.' + inspected.reason) }));
        }
        parsed = graph;
        setContinuationCopy(Boolean(inspected.continuationCopy));
      } else {
        const original = cloneWorkflow(raw);
        const copy = adaptClipStreamContinuation(original);
        parsed = copy ?? original;
        setContinuationCopy(Boolean(copy));
      }
      setConverting(false);
      const inferredMedia = inferWorkflowMediaType(parsed as Record<string, Record<string, unknown>>);
      setImportedGraph(parsed);
      setMediaType(inferredMedia);
      if (defaultName && !name.trim()) setName(defaultName);
      else if (!name.trim()) setName(inferredMedia === 'video' ? 'ComfyUI 视频' : 'ComfyUI 图片');
      void inspectImportedGraph(parsed);
    } catch (cause) {
      if (inspection.current !== revision) return;
      setConverting(false);
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const buildImportedConfig = (): Omit<ComfyUIWorkflowDefinition, 'id'> | null => {
    if (!importedGraph) return null;
    const suggested = suggestComfyUIBindings(importedGraph);
    const loras = detectLoraSlots(importedGraph);
    return {
      name: name.trim() || (mediaType === 'video' ? 'ComfyUI 视频' : 'ComfyUI 图片'),
      mediaType,
      config: {
        workflow: importedGraph,
        referenceLimits: limits,
        bindings: {
          ...suggested,
          ...(detectedCapacity > suggested.images.length ? { maxImages: detectedCapacity } : {}),
          ...(loras.length ? { loras } : {}),
        },
        outputNodeIds: suggestComfyUIOutputNodes(importedGraph),
      },
    };
  };

  const handleLoadCheckpoints = async () => {
    setLoadingCheckpoints(true);
    setError('');
    try {
      const transport = createComfyProviderTransport(provider);
      const list = await listComfyUICheckpoints(transport);
      setCheckpoints(list);
      if (list.length > 0 && !checkpoint.trim()) setCheckpoint(list[0]);
      if (list.length === 0) setError(t('settings.comfyui.noCheckpoints'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingCheckpoints(false);
    }
  };

  const submit = async (openConfig: boolean) => {
    setSaving(true);
    setError('');
    try {
      let definition: Omit<ComfyUIWorkflowDefinition, 'id'> | null = null;
      if (tab === 'import') {
        definition = buildImportedConfig();
        if (!definition) {
          setError(t('ui.comfy.addPickFile'));
          setSaving(false);
          return;
        }
      } else if (templateId === 'video-upscale') {
        const tpl = makeVideoUpscaleTemplate(upscaler);
        const transport = createComfyProviderTransport(provider);
        const info = await transport.json('/object_info', 'GET');
        const result = preflightComfyUIWorkflow(info, tpl.workflow);
        if (!result.ok) throw new Error(t('ui.comfy.missingDependencies', {
          nodes: result.missingNodeClasses.map(item => item.classType).join(', ') || '—',
          models: result.missingModelFiles.map(item => item.filename).join(', ') || '—',
        }));
        definition = { name: templateName.trim() || t('ui.comfy.upscaleTitle'), mediaType: 'video',
          config: { ...tpl, pollIntervalMs: 1500, pollTimeoutMs: 600000 } };
      } else {
        if (!checkpoint.trim()) {
          setError(t('ui.comfy.connCheckpointRequired'));
          setSaving(false);
          return;
        }
        const tpl = createComfyUIWorkflowTemplate(templateId, checkpoint.trim());
        definition = {
          name: templateName.trim() || (templateId === 'text-to-image' ? t('ui.comfy.connStarterT2i') : t('ui.comfy.connStarterI2i')),
          mediaType: 'image',
          config: { ...tpl, pollIntervalMs: 1500, pollTimeoutMs: 600000 },
        };
      }
      const createdId = await useCustomProvidersStore.getState().addComfyWorkflow(provider.id, definition);
      const updated = useCustomProvidersStore.getState().providers.find((item) => item.id === provider.id);
      const created = updated ? readComfyUIWorkflows(updated).workflows.find((item) => item.id === createdId) : undefined;
      onClose();
      if (created && onCreated) onCreated(created, openConfig);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const summary = importedGraph ? (() => {
    const suggested = suggestComfyUIBindings(importedGraph);
    const loras = detectLoraSlots(importedGraph);
    const outputs = suggestComfyUIOutputNodes(importedGraph);
    return {
      nodes: Object.keys(importedGraph).length,
      prompt: stockVideoUpscale(importedGraph) ? t('ui.comfy.promptNotNeeded') : suggested.prompt ? `#${suggested.prompt.nodeId}` : t('ui.comfy.cfgUnbound'),
      seed: suggested.seed ? `#${suggested.seed.nodeId}` : t('ui.comfy.cfgUnbound'),
      images: t('ui.comfy.refRanges', referenceCounts({ workflow: importedGraph, bindings: suggested, referenceLimits: limits })),
      loras: loras.length,
      outputs: outputs.length ? outputs.map((id) => `#${id}`).join(', ') : t('ui.comfy.cfgUnbound'),
    };
  })() : null;

  return (
    <UiModal
      isOpen
      title={t('ui.comfy.addTitle')}
      description={t('ui.comfy.addHint')}
      onClose={onClose}
      widthClassName="w-[min(700px,calc(100vw-48px))]"
      footer={(
        <>
          <UiButton type="button" variant="ghost" onClick={onClose}>{t('common.cancel')}</UiButton>
          <UiButton
            type="button"
            variant="secondary"
            disabled={saving || (tab === 'import' && !importedGraph)}
            onClick={() => void submit(true)}
          >
            {t('ui.comfy.addAndConfigure')}
          </UiButton>
          <UiButton
            type="button"
            variant="primary"
            loading={saving}
            disabled={tab === 'import' && !importedGraph}
            onClick={() => void submit(false)}
          >
            {t('ui.comfy.addDirect')}
          </UiButton>
        </>
      )}
    >
      <div className="space-y-4">
        <UiTabs
          value={tab}
          onChange={(next) => { setTab(next); setError(''); }}
          options={[
            { value: 'import', label: t('ui.comfy.addTabImport'), icon: <FileUp size={14} /> },
            { value: 'template', label: t('ui.comfy.addTabTemplate'), icon: <Sparkles size={14} /> },
          ]}
        />

        {tab === 'import' ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-line bg-bg/40 p-4">
              <UiButton type="button" variant="secondary" icon={<FileUp />} onClick={() => fileRef.current?.click()}>
                {t('ui.comfy.addPickFile')}
              </UiButton>
              <span className="min-w-0 flex-1 text-xs text-text-muted">{t('ui.comfy.addDropHint')}</span>
              <UiButton type="button" variant="ghost" size="sm" onClick={() => setPasteOpen((prev) => !prev)}>
                {t('ui.comfy.addPasteToggle')}
              </UiButton>
              <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file) return;
                  void file.text().then((content) => applyRawWorkflow(content, file.name.replace(/\.json$/i, '')));
                }}
              />
            </div>

            {pasteOpen && (
              <div className="space-y-2">
                <UiTextArea
                  className="h-32 font-mono text-xs"
                  value={pasteText}
                  placeholder="{ ... }"
                  onChange={(event) => setPasteText(event.target.value)}
                />
                <UiButton type="button" variant="secondary" size="sm" onClick={() => applyRawWorkflow(pasteText)}>
                  {t('ui.comfy.addDetectedSummary')}
                </UiButton>
              </div>
            )}

            {converting && <p role="status" className="text-xs text-text-muted">{t('ui.comfy.scanBusy')}</p>}
            {continuationCopy && <p className="text-xs text-primary">{t('ui.comfy.scanContinuationCopy')}</p>}
            {importedGraph && summary && (
              <div className="space-y-3 rounded-lg border border-line bg-surface p-3.5">
                <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                  <label className="block text-xs font-medium text-text-muted">
                    {t('ui.comfy.cfgName')}
                    <UiInput className="mt-1" value={name} onChange={(event) => setName(event.target.value)} />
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
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="inline-flex items-center gap-1 font-medium text-text-muted">
                    <Layers size={13} />
                    {t('ui.comfy.addDetectedSummary')}:
                  </span>
                  <UiBadge>{summary.nodes} 节点</UiBadge>
                  <UiBadge tone={summary.prompt === t('ui.comfy.cfgUnbound') ? 'warning' : 'neutral'}>
                    {t('ui.comfy.cfgPrompt')} {summary.prompt}
                  </UiBadge>
                  <UiBadge>{t('ui.comfy.cfgSeed')} {summary.seed}</UiBadge>
                  <UiBadge tone={detectedCapacity > 1 ? 'accent' : 'neutral'}>{summary.images}</UiBadge>
                  {summary.loras > 0 && <UiBadge tone="accent">{t('ui.comfy.wfLoraCount', { count: summary.loras })}</UiBadge>}
                  <UiBadge>{t('ui.comfy.cfgOutput')} {summary.outputs}</UiBadge>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <UiButton
                    type="button"
                    variant="ghost"
                    size="sm"
                    loading={checking}
                    onClick={() => void inspectImportedGraph(importedGraph)}
                  >
                    {t('ui.comfy.addCheckServer')}
                  </UiButton>
                  {preflightNote && (
                    <span className={`inline-flex items-center gap-1 text-xs ${preflightNote.ok ? 'text-success' : 'text-warning'}`}>
                      {preflightNote.ok && <CheckCircle2 size={13} />}
                      {preflightNote.text}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              {([
                ['video-upscale', t('ui.comfy.upscaleTitle'), t('ui.comfy.upscaleDesc'), t('ui.comfy.upscaleTitle')],
                ['text-to-image', t('settings.comfyui.templates.text-to-image.title'), t('settings.comfyui.templates.text-to-image.description'), t('ui.comfy.connStarterT2i')],
                ['image-to-image', t('settings.comfyui.templates.image-to-image.title'), t('settings.comfyui.templates.image-to-image.description'), t('ui.comfy.connStarterI2i')],
              ] as const).map(([id, title, desc, defaultTitle]) => (
                <UiChipButton
                  key={id}
                  active={templateId === id}
                  onClick={() => { setTemplateId(id); setTemplateName(defaultTitle); }}
                  className="h-auto flex-col items-start justify-start gap-1 whitespace-normal rounded-lg p-3 text-left"
                >
                  <span className="text-xs font-semibold text-text-dark">{title}</span>
                  <span className="text-[11px] leading-4 text-text-muted">{desc}</span>
                </UiChipButton>
              ))}
            </div>

            <label className="block text-xs font-medium text-text-muted">
              {t('ui.comfy.cfgName')}
              <UiInput className="mt-1" value={templateName} onChange={(event) => setTemplateName(event.target.value)} />
            </label>

            {templateId === 'video-upscale' ? <label className="block text-xs font-medium text-text-muted">
              {t('ui.comfy.upscaleModel')}
              <UiInput className="mt-1 font-mono" value={upscaler} onChange={event => setUpscaler(event.target.value)} />
            </label> : <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
              <label className="block text-xs font-medium text-text-muted">
                {t('ui.comfy.connCheckpoint')}
                <UiInput
                  className="mt-1 font-mono"
                  value={checkpoint}
                  list="comfy-add-checkpoints"
                  onChange={(event) => setCheckpoint(event.target.value)}
                  placeholder="model.safetensors"
                />
                <datalist id="comfy-add-checkpoints">
                  {checkpoints.map((item) => <option key={item} value={item} />)}
                </datalist>
              </label>
              <UiButton type="button" variant="secondary" size="sm" icon={<Download />} loading={loadingCheckpoints} onClick={() => void handleLoadCheckpoints()}>
                {t('ui.comfy.connLoadCheckpoints')}
              </UiButton>
            </div>}
          </div>
        )}

        {error && <p role="alert" className="rounded-lg border border-danger/25 bg-danger/8 px-3 py-2 text-xs leading-5 text-danger">{error}</p>}
      </div>
    </UiModal>
  );
}
