import { ComfyDiscoveryDialog } from './ComfyDiscoveryDialog';
import { useState } from 'react';
import { CheckCircle2, Copy, Pencil, PlugZap, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UiBadge, UiButton, UiConfirm, UiIconButton } from '@/components/ui';
import { useCustomProvidersStore, type CustomProviderConfig } from '@/stores/customProvidersStore';
import { readComfyUIWorkflows, type ComfyUIWorkflowDefinition } from '@/features/channels/application/comfyWorkflows';
import { inspectComfyUIConnection, type ComfyUIConnectionStats } from '@/features/channels/application/comfyConnection';
import { preflightComfyUIWorkflow } from '@/features/channels/adapters/comfyui/preflight';
import { createComfyProviderTransport } from '@/features/canvas/infrastructure/comfyProviderTransport';
import { ComfyWorkflowConfigDialog } from './ComfyWorkflowConfigDialog';
import { ComfyAddWorkflowDialog } from './ComfyAddWorkflowDialog';

interface WorkflowPreflightState {
  ok: boolean;
  detail?: string;
}

/**
 * One ComfyUI server connection card: live server health/VRAM, all image & video
 * workflows hosted on that server, graphical workflow configuration, and adding workflows.
 */
export function ComfyWorkflowManager({ provider, onEdit }: { provider: CustomProviderConfig; onEdit(): void }) {
  const { t } = useTranslation();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [stats, setStats] = useState<ComfyUIConnectionStats | null>(null);
  const [preflights, setPreflights] = useState<Record<string, WorkflowPreflightState>>({});
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deletingProvider, setDeletingProvider] = useState(false);
  const [configuring, setConfiguring] = useState<ComfyUIWorkflowDefinition | null>(null);
  const [scanning, setScanning] = useState(false);
  const [adding, setAdding] = useState(false);

  let workflows: ComfyUIWorkflowDefinition[] = [];
  try {
    workflows = readComfyUIWorkflows(provider).workflows;
  } catch {
    /* Connection editing remains available to inspect or repair incomplete legacy data. */
  }

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const checkAll = async () => {
    const transport = createComfyProviderTransport(provider);
    const next = await inspectComfyUIConnection(transport);
    setStats(next);
    if (!next.reachable || !workflows.length) {
      setPreflights({});
      return;
    }
    const info = await transport.json('/object_info', 'GET');
    const results: Record<string, WorkflowPreflightState> = {};
    for (const workflow of workflows) {
      const result = preflightComfyUIWorkflow(info, workflow.config.workflow);
      results[workflow.id] = result.ok
        ? { ok: true }
        : {
          ok: false,
          detail: t('ui.comfy.missingDependencies', {
            nodes: result.missingNodeClasses.map((entry) => entry.classType).join(', ') || '—',
            models: result.missingModelFiles.map((entry) => entry.filename).join(', ') || '—',
          }),
        };
    }
    setPreflights(results);
  };

  const formatRefsBadge = (workflow: ComfyUIWorkflowDefinition): string => {
    const images = workflow.config.bindings?.images ?? [];
    const maxImages = workflow.config.bindings?.maxImages ?? 0;
    if (maxImages > images.length) return t('ui.comfy.wfRefsMax', { max: maxImages });
    if (images.length > 0) return t('ui.comfy.wfRefsCount', { count: images.length });
    return t('ui.comfy.wfNoRefs');
  };

  return (
    <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-semibold text-text-dark">{provider.label}</h4>
            {stats && (
              <UiBadge tone={stats.reachable ? 'success' : 'danger'}>
                {stats.reachable ? t('ui.comfy.connected') : t('ui.comfy.unreachable')}
                {stats.system?.version ? ` · ${stats.system.version}` : ''}
              </UiBadge>
            )}
          </div>
          <p className="mt-1 break-all font-mono text-xs text-text-subtle">{provider.baseUrl}</p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <UiButton variant="secondary" size="sm" icon={<PlugZap />} disabled={busy} loading={busy} onClick={() => void run(checkAll)}>
            {t('ui.comfy.check')}
          </UiButton>
          <UiButton variant="ghost" size="sm" icon={<Pencil />} onClick={onEdit}>
            {t('ui.comfy.connEditAction')}
          </UiButton>
          <UiIconButton
            size="sm"
            title={t('ui.comfy.deleteConnection')}
            aria-label={`${provider.label} · ${t('ui.comfy.deleteConnection')}`}
            onClick={() => setDeletingProvider(true)}
          >
            <Trash2 />
          </UiIconButton>
        </div>
      </header>

      {stats && (
        <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-raised px-3 py-2 text-xs text-text-muted">
          {stats.queue && <span>{t('ui.comfy.queue', stats.queue)}</span>}
          {stats.system?.devices?.map((device, index) => (
            <span key={index}>
              {device.name ?? device.type}
              {device.vram_free !== undefined && device.vram_total !== undefined
                ? ` · ${(device.vram_free / 1073741824).toFixed(1)} / ${(device.vram_total / 1073741824).toFixed(1)} GB`
                : ''}
            </span>
          ))}
          {Object.values(stats.errors).map((message) => (
            <span key={message} className="text-warning">{message}</span>
          ))}
        </div>
      )}

      <div className="divide-y divide-line">
        {workflows.map((workflow) => {
          const loraCount = workflow.config.bindings?.loras?.length ?? 0;
          const preflight = preflights[workflow.id];
          return (
            <div key={workflow.id} className="py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    workflow.mediaType === 'video'
                      ? 'bg-cap-video/12 text-cap-video'
                      : 'bg-cap-image/12 text-cap-image'
                  }`}
                >
                  {t(`rework.${workflow.mediaType}`)}
                </span>
                <span className="min-w-0 truncate text-sm font-medium text-text-dark">{workflow.name}</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <UiBadge tone="neutral">{formatRefsBadge(workflow)}</UiBadge>
                  {loraCount > 0 && <UiBadge tone="accent">{t('ui.comfy.wfLoraCount', { count: loraCount })}</UiBadge>}
                  {preflight && (
                    <UiBadge tone={preflight.ok ? 'success' : 'warning'}>
                      {preflight.ok && <CheckCircle2 size={11} className="mr-1 inline" />}
                      {t(preflight.ok ? 'ui.comfy.wfDepOk' : 'ui.comfy.wfDepMissing')}
                    </UiBadge>
                  )}
                </div>

                <div className="ml-auto flex items-center gap-1">
                  <UiButton
                    size="sm"
                    variant="secondary"
                    icon={<SlidersHorizontal />}
                    disabled={busy}
                    aria-label={`${workflow.name} · ${t('ui.comfy.wfConfigure')}`}
                    onClick={() => setConfiguring(workflow)}
                  >
                    {t('ui.comfy.wfConfigure')}
                  </UiButton>
                  <UiIconButton
                    size="sm"
                    disabled={busy}
                    title={t('ui.comfy.duplicate')}
                    aria-label={`${workflow.name} · ${t('ui.comfy.duplicate')}`}
                    onClick={() => void run(async () => {
                      await useCustomProvidersStore.getState().addComfyWorkflow(provider.id, {
                        name: `${workflow.name} (${t('ui.comfy.copy')})`,
                        mediaType: workflow.mediaType,
                        config: workflow.config,
                      });
                    })}
                  >
                    <Copy />
                  </UiIconButton>
                  <UiIconButton
                    size="sm"
                    disabled={busy}
                    title={t('rework.delete')}
                    aria-label={`${workflow.name} · ${t('rework.delete')}`}
                    onClick={() => setDeleting(workflow.id)}
                  >
                    <Trash2 />
                  </UiIconButton>
                </div>
              </div>
              {preflight && !preflight.ok && preflight.detail && (
                <p className="mt-1.5 rounded-md bg-warning/8 px-2.5 py-1 text-[11px] leading-5 text-warning">
                  {preflight.detail}
                </p>
              )}
            </div>
          );
        })}

        {!workflows.length && (
          <p className="py-4 text-center text-xs text-text-subtle">{t('ui.comfy.wfEmpty')}</p>
        )}
      </div>

      <footer className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <UiButton size="sm" disabled={busy} onClick={() => setScanning(true)}>{t('ui.comfy.scan')}</UiButton>
        <UiButton size="sm" variant="secondary" icon={<Plus />} disabled={busy} onClick={() => setAdding(true)}>
          {t('ui.comfy.import')}
        </UiButton>
        <span className="text-xs text-text-subtle">{t('ui.comfy.addHint')}</span>
      </footer>

      {scanning && <ComfyDiscoveryDialog provider={provider} onClose={() => setScanning(false)}
        onImported={count => { setScanning(false); setNotice(t('ui.comfy.scanImported', { count })); }} />}
      {configuring && (
        <ComfyWorkflowConfigDialog
          provider={provider}
          workflow={configuring}
          onClose={() => setConfiguring(null)}
          onSaved={() => {
            setNotice(t('ui.comfy.cfgSaved'));
            setPreflights((prev) => {
              const next = { ...prev };
              delete next[configuring.id];
              return next;
            });
          }}
        />
      )}

      {adding && (
        <ComfyAddWorkflowDialog
          provider={provider}
          onClose={() => setAdding(false)}
          onCreated={(created, openConfig) => {
            setNotice(t('ui.comfy.imported'));
            if (openConfig) setConfiguring(created);
          }}
        />
      )}

      {error && <p role="alert" className="text-xs leading-6 text-danger">{error}</p>}
      {notice && <p role="status" className="text-xs leading-6 text-text-muted">{notice}</p>}

      <UiConfirm
        isOpen={deletingProvider}
        title={t('ui.comfy.deleteConnection')}
        description={t('ui.comfy.deleteConnectionHint')}
        confirmLabel={t('rework.delete')}
        onClose={() => setDeletingProvider(false)}
        onConfirm={() => {
          setDeletingProvider(false);
          void run(async () => { useCustomProvidersStore.getState().removeProvider(provider.id); });
        }}
      />

      <UiConfirm
        isOpen={Boolean(deleting)}
        title={t('rework.delete')}
        description={t('ui.comfy.deleteHint')}
        confirmLabel={t('rework.delete')}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) void run(() => useCustomProvidersStore.getState().removeComfyWorkflow(provider.id, deleting));
        }}
      />
    </section>
  );
}
