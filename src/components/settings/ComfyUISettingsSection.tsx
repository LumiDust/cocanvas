import { useEffect, useState } from 'react';
import { PlugZap, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ComfyWorkflowManager } from './ComfyWorkflowManager';
import { ComfyConnectionDialog } from './ComfyConnectionDialog';
import { UiButton } from '@/components/ui';
import { useCustomProvidersStore, type CustomProviderConfig } from '@/stores/customProvidersStore';

export function ComfyUISettingsSection() {
  const { t } = useTranslation();
  const providers = useCustomProvidersStore((state) => state.providers).filter((provider) => provider.apiStyle === 'comfyui');
  const pendingEditId = useCustomProvidersStore((state) => state.pendingEditId);
  const setPendingEditId = useCustomProvidersStore((state) => state.setPendingEditId);
  const [dialogTarget, setDialogTarget] = useState<'new' | CustomProviderConfig | null>(null);

  useEffect(() => {
    if (!pendingEditId) return;
    const match = providers.find((provider) => provider.id === pendingEditId);
    if (match) {
      setDialogTarget(match);
      setPendingEditId(null);
    }
  }, [pendingEditId, providers, setPendingEditId]);

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--line)] px-6 py-5">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-text-dark">ComfyUI</h2>
          <p className="mt-1 max-w-2xl text-[13px] text-text-muted">{t('settings.comfyui.description')}</p>
        </div>
        <UiButton variant="primary" size="sm" icon={<Plus />} onClick={() => setDialogTarget('new')}>
          {t('settings.comfyui.newConnection')}
        </UiButton>
      </div>

      <div className="ui-scrollbar flex-1 space-y-4 overflow-y-auto p-6">
        {providers.length > 0 ? (
          <section aria-label={t('settings.comfyui.savedConnections')} className="space-y-3">
            <h3 className="text-[13px] font-semibold text-text-dark">{t('settings.comfyui.savedConnections')}</h3>
            <div className="grid gap-4">
              {providers.map((provider) => (
                <ComfyWorkflowManager
                  key={provider.id}
                  provider={provider}
                  onEdit={() => setDialogTarget(provider)}
                />
              ))}
            </div>
          </section>
        ) : (
          <section className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-surface/60 px-6 py-12 text-center">
            <div className="grid h-10 w-10 place-items-center rounded-full bg-raised text-text-muted">
              <PlugZap size={18} />
            </div>
            <h3 className="mt-3 text-sm font-semibold text-text-dark">{t('ui.comfy.emptyTitle')}</h3>
            <p className="mt-1 max-w-md text-xs leading-5 text-text-muted">{t('ui.comfy.emptyHint')}</p>
            <UiButton className="mt-4" variant="primary" size="sm" icon={<Plus />} onClick={() => setDialogTarget('new')}>
              {t('settings.comfyui.newConnection')}
            </UiButton>
          </section>
        )}
      </div>

      {dialogTarget && (
        <ComfyConnectionDialog
          provider={dialogTarget === 'new' ? null : dialogTarget}
          onClose={() => setDialogTarget(null)}
        />
      )}
    </>
  );
}
