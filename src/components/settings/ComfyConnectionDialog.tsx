import { useState } from 'react';
import { CheckCircle2, Download, PlugZap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UiButton, UiChipButton, UiInput, UiModal, UiSelect } from '@/components/ui';
import { SecretField } from '@/features/secrets/SecretField';
import { useCustomProvidersStore, type CustomProviderConfig } from '@/stores/customProvidersStore';
import { resolveComfyUIProviderAuth, resolveComfyUIUrls } from '@/features/channels/adapters/comfyui/url';
import { inspectComfyUIConnection, type ComfyUIConnectionStats } from '@/features/channels/application/comfyConnection';
import { createComfyProviderTransport } from '@/features/canvas/infrastructure/comfyProviderTransport';
import { createComfyUIWorkflowTemplate, listComfyUICheckpoints } from '@/features/canvas/infrastructure/comfyuiGateway';
import type { ComfyUIWorkflowCollection } from '@/features/channels/application/comfyWorkflows';

type AuthMode = 'none' | 'bearer' | 'header' | 'query';
type StarterChoice = 'empty' | 'text-to-image' | 'image-to-image';

function readInitialAuth(provider?: CustomProviderConfig | null): { mode: AuthMode; name: string; prefix: string } {
  if (!provider) return { mode: 'none', name: 'x-api-key', prefix: '' };
  const resolved = resolveComfyUIProviderAuth(provider);
  return {
    mode: resolved.config.mode,
    name: 'name' in resolved.config ? resolved.config.name : 'x-api-key',
    prefix: resolved.prefix,
  };
}

/**
 * Create or edit a ComfyUI server connection without touching existing workflows.
 * One connection holds multiple image and video workflows; editing only updates endpoint/auth.
 */
export function ComfyConnectionDialog({ provider, onClose }: {
  provider?: CustomProviderConfig | null;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const isEditing = Boolean(provider);
  const initialAuth = readInitialAuth(provider);

  const [label, setLabel] = useState(provider?.label ?? 'ComfyUI 本地');
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? 'http://127.0.0.1:8188');
  const [authMode, setAuthMode] = useState<AuthMode>(initialAuth.mode);
  const [authName, setAuthName] = useState(initialAuth.name);
  const [authPrefix, setAuthPrefix] = useState(initialAuth.prefix);
  const [apiKey, setApiKey] = useState(provider?.apiKey ?? '');

  const [starter, setStarter] = useState<StarterChoice>('empty');
  const [checkpoint, setCheckpoint] = useState('');
  const [checkpoints, setCheckpoints] = useState<string[]>([]);
  const [loadingCheckpoints, setLoadingCheckpoints] = useState(false);

  const [testing, setTesting] = useState(false);
  const [stats, setStats] = useState<ComfyUIConnectionStats | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const buildAuthExtra = () => ({
    allowNoApiKey: authMode === 'none',
    auth: {
      mode: authMode,
      ...(authMode === 'header' || authMode === 'query' ? { name: authName.trim() || (authMode === 'query' ? 'key' : 'x-api-key') } : {}),
      ...(authPrefix.trim() ? { prefix: authPrefix.trim() } : {}),
    },
  });

  const buildProbeConfig = (): CustomProviderConfig => {
    const resolved = resolveComfyUIUrls(baseUrl);
    return {
      ...(provider ?? {
        id: 'comfy-probe',
        models: [],
        supportsWebSearch: false,
        responseFormat: 'generic' as const,
      }),
      label: label.trim() || 'ComfyUI',
      baseUrl: resolved.base,
      apiStyle: 'comfyui',
      endpointPath: '/prompt',
      httpMethod: 'POST',
      apiKey: authMode === 'none' ? '' : apiKey,
      extraParams: { ...(provider?.extraParams ?? {}), ...buildAuthExtra() },
    };
  };

  const handleTest = async () => {
    setTesting(true);
    setError('');
    setStats(null);
    try {
      const transport = createComfyProviderTransport(buildProbeConfig());
      const next = await inspectComfyUIConnection(transport);
      setStats(next);
      if (!next.reachable) {
        setError(next.errors.systemStats ?? next.errors.queue ?? t('ui.comfy.unreachable'));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setTesting(false);
    }
  };

  const handleLoadCheckpoints = async () => {
    setLoadingCheckpoints(true);
    setError('');
    try {
      const transport = createComfyProviderTransport(buildProbeConfig());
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

  const handleSave = async () => {
    setSaving(true);
    setError('');
    try {
      const resolved = resolveComfyUIUrls(baseUrl);
      const authExtra = buildAuthExtra();
      if (provider) {
        await useCustomProvidersStore.getState().updateProvider(provider.id, {
          label: label.trim() || provider.label,
          baseUrl: resolved.base,
          apiKey: authMode === 'none' ? '' : apiKey,
          extraParams: { ...(provider.extraParams ?? {}), ...authExtra },
        });
        onClose();
        return;
      }

      if (starter !== 'empty' && !checkpoint.trim()) {
        setError(t('ui.comfy.connCheckpointRequired'));
        setSaving(false);
        return;
      }

      const id = `cp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      let comfyWorkflows: ComfyUIWorkflowCollection = { version: 1, selectedWorkflowId: null, workflows: [] };
      if (starter !== 'empty') {
        const template = createComfyUIWorkflowTemplate(starter, checkpoint.trim());
        const workflowId = starter;
        comfyWorkflows = {
          version: 1,
          selectedWorkflowId: workflowId,
          workflows: [{
            id: workflowId,
            name: starter === 'text-to-image' ? t('ui.comfy.connStarterT2i') : t('ui.comfy.connStarterI2i'),
            mediaType: 'image',
            config: { ...template, pollIntervalMs: 1500, pollTimeoutMs: 600000 },
          }],
        };
      }

      await useCustomProvidersStore.getState().addProvider({
        id,
        label: label.trim() || 'ComfyUI 本地',
        mediaType: 'image',
        baseUrl: resolved.base,
        endpointPath: '/prompt',
        modelListEndpointPath: '',
        httpMethod: 'POST',
        apiKey: authMode === 'none' ? '' : apiKey,
        apiStyle: 'comfyui',
        models: comfyWorkflows.workflows.map((entry) => entry.id),
        supportsWebSearch: false,
        extraHeaders: {},
        queryParams: {},
        responseFormat: 'generic',
        extraParams: authExtra,
        comfyWorkflows,
      });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <UiModal
      isOpen
      title={t(isEditing ? 'ui.comfy.connEditTitle' : 'ui.comfy.connNewTitle')}
      description={t('ui.comfy.connHint')}
      onClose={onClose}
      widthClassName="w-[min(640px,calc(100vw-48px))]"
      footer={(
        <>
          <UiButton type="button" variant="secondary" size="sm" icon={<PlugZap />} loading={testing} onClick={() => void handleTest()}>
            {testing ? t('ui.comfy.connTesting') : t('ui.comfy.connTest')}
          </UiButton>
          <div className="ml-auto flex items-center gap-2">
            <UiButton type="button" variant="ghost" onClick={onClose}>{t('common.cancel')}</UiButton>
            <UiButton type="button" variant="primary" loading={saving} onClick={() => void handleSave()}>
              {t(isEditing ? 'ui.comfy.connSave' : 'ui.comfy.connCreate')}
            </UiButton>
          </div>
        </>
      )}
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-medium text-text-muted">
            {t('ui.comfy.connLabel')}
            <UiInput
              className="mt-1.5"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder={t('ui.comfy.connLabelPlaceholder')}
            />
          </label>
          <label className="block text-xs font-medium text-text-muted">
            {t('ui.comfy.connBaseUrl')}
            <UiInput
              className="mt-1.5 font-mono"
              value={baseUrl}
              onChange={(event) => { setBaseUrl(event.target.value); setStats(null); }}
              placeholder="http://127.0.0.1:8188"
            />
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-medium text-text-muted">
            {t('ui.comfy.connAuth')}
            <UiSelect className="mt-1.5 h-9 text-xs" value={authMode} onChange={(event) => setAuthMode(event.target.value as AuthMode)}>
              <option value="none">{t('ui.comfy.connAuthNone')}</option>
              <option value="bearer">{t('ui.comfy.connAuthBearer')}</option>
              <option value="header">{t('ui.comfy.connAuthHeader')}</option>
              <option value="query">{t('ui.comfy.connAuthQuery')}</option>
            </UiSelect>
          </label>
          {authMode !== 'none' && (
            <div className="block text-xs font-medium text-text-muted">
              {t('ui.comfy.connApiKey')}
              <SecretField className="mt-1.5" label={t('ui.comfy.connApiKey')} value={apiKey} onChange={setApiKey} />
            </div>
          )}
          {(authMode === 'header' || authMode === 'query') && (
            <>
              <label className="block text-xs font-medium text-text-muted">
                {t('ui.comfy.connAuthName')}
                <UiInput className="mt-1.5 font-mono" value={authName} onChange={(event) => setAuthName(event.target.value)} placeholder={authMode === 'query' ? 'key' : 'x-api-key'} />
              </label>
              <label className="block text-xs font-medium text-text-muted">
                {t('ui.comfy.connAuthPrefix')}
                <UiInput className="mt-1.5 font-mono" value={authPrefix} onChange={(event) => setAuthPrefix(event.target.value)} placeholder="Token" />
              </label>
            </>
          )}
        </div>

        {!isEditing && (
          <section className="space-y-2.5 rounded-lg border border-line bg-bg/40 p-3">
            <div>
              <h4 className="text-xs font-semibold text-text-dark">{t('ui.comfy.connStarter')}</h4>
              <p className="mt-0.5 text-[11px] text-text-muted">{t('ui.comfy.connStarterHint')}</p>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              {([
                ['empty', t('ui.comfy.connStarterEmpty')],
                ['text-to-image', t('ui.comfy.connStarterT2i')],
                ['image-to-image', t('ui.comfy.connStarterI2i')],
              ] as const).map(([value, title]) => (
                <UiChipButton
                  key={value}
                  active={starter === value}
                  onClick={() => setStarter(value)}
                  className="h-auto justify-start rounded-lg px-3 py-2 text-left text-xs font-medium"
                >
                  {title}
                </UiChipButton>
              ))}
            </div>
            {starter !== 'empty' && (
              <div className="grid gap-2 pt-1 sm:grid-cols-[1fr_auto] sm:items-end">
                <label className="block text-xs font-medium text-text-muted">
                  {t('ui.comfy.connCheckpoint')}
                  <UiInput
                    className="mt-1 font-mono"
                    value={checkpoint}
                    list="comfy-conn-checkpoints"
                    onChange={(event) => setCheckpoint(event.target.value)}
                    placeholder="model.safetensors"
                  />
                  <datalist id="comfy-conn-checkpoints">
                    {checkpoints.map((item) => <option key={item} value={item} />)}
                  </datalist>
                </label>
                <UiButton type="button" variant="secondary" size="sm" icon={<Download />} loading={loadingCheckpoints} onClick={() => void handleLoadCheckpoints()}>
                  {t('ui.comfy.connLoadCheckpoints')}
                </UiButton>
              </div>
            )}
          </section>
        )}

        {stats?.reachable && (
          <div role="status" className="flex items-start gap-2 rounded-lg border border-success/25 bg-success/8 px-3 py-2 text-xs text-success">
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div>
              <span>{t('ui.comfy.connected')} · {stats.system?.version ?? t('ui.comfy.unknownVersion')}</span>
              {stats.queue && <span className="ml-2 text-text-muted">{t('ui.comfy.queue', stats.queue)}</span>}
              {stats.system?.devices?.[0] && stats.system.devices[0].vram_free !== undefined && stats.system.devices[0].vram_total !== undefined && (
                <span className="ml-2 text-text-muted">
                  {(stats.system.devices[0].vram_free / 1073741824).toFixed(1)} / {(stats.system.devices[0].vram_total / 1073741824).toFixed(1)} GB
                </span>
              )}
            </div>
          </div>
        )}

        {error && <p role="alert" className="rounded-lg border border-danger/25 bg-danger/8 px-3 py-2 text-xs leading-5 text-danger">{error}</p>}
      </div>
    </UiModal>
  );
}
