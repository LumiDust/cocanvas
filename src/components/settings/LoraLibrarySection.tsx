import { useTranslation } from 'react-i18next';
import { useCustomProvidersStore } from '@/stores/customProvidersStore';
import { loraLibraryKey } from '@/features/channels/application/loraSync';
import { LoraLibraryPanel } from './LoraLibraryPanel';

/** One library per ComfyUI server, independent of how many channels point at it. */
export function LoraLibrarySection() {
  const { t } = useTranslation();
  const providers = useCustomProvidersStore((state) => state.providers).filter((provider) => provider.apiStyle === 'comfyui');
  const servers = providers.filter((provider, index) => providers.findIndex((other) => loraLibraryKey(other.baseUrl) === loraLibraryKey(provider.baseUrl)) === index);

  return <>
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--line)] px-6 py-5">
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold text-text-dark">{t('ui.comfy.loraLibrary')}</h2>
        <p className="mt-1 text-xs text-text-muted">{t('ui.comfy.loraLibraryHint')}</p>
      </div>
    </div>
    <div className="ui-scrollbar flex-1 space-y-4 overflow-y-auto p-6">
      {servers.length === 0 && <p className="text-xs text-text-subtle">{t('ui.comfy.loraNoServer')}</p>}
      {servers.map((provider) => <LoraLibraryPanel key={loraLibraryKey(provider.baseUrl)} provider={provider} />)}
    </div>
  </>;
}
