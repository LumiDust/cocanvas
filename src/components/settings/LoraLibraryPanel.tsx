import { LoraAliasDialog } from './LoraAliasDialog';
import { useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CustomProviderConfig } from '@/stores/customProvidersStore';
import { createComfyProviderTransport } from '@/features/canvas/infrastructure/comfyProviderTransport';
import { loraLibraryKey, syncProviderLoras } from '@/features/channels/application/loraSync';
import { mediaKindOf, suggestAlias, suggestTags } from '@/features/channels/application/loraNaming';
import { loraLabel } from '@/features/channels/application/loraCatalog';
import { useLoraLibraryStore } from '@/features/channels/store/loraLibraryStore';

/** Installed LoRAs for one connection: alias, capability tags and missing files. */
export function LoraLibraryPanel({ provider }: { provider: CustomProviderConfig }) {
  const { t } = useTranslation();
  const libraryKey = loraLibraryKey(provider.baseUrl);
  const library = useLoraLibraryStore((state) => state.libraries[libraryKey]);
  const annotate = useLoraLibraryStore((state) => state.annotate);
  const [naming, setNaming] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(true);

  const refresh = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const transport = createComfyProviderTransport(provider);
      await syncProviderLoras(libraryKey, () => transport.json('/models/loras', 'GET'),
        (file) => transport.json('/view_metadata/loras?filename=' + encodeURIComponent(file), 'GET'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  };

  const entries = library?.entries ?? [];
  // Libraries synced before the heuristics existed still need their first alias and tags.
  useEffect(() => {
    for (const entry of entries) {
      if (entry.alias || entry.tags.length) continue;
      const alias = suggestAlias(entry.file);
      const tags = suggestTags(entry.file);
      if (!alias && !tags.length) continue;
      annotate(libraryKey, entry.id, { alias, tags });
    }
  }, [entries, libraryKey, annotate]);
  return <div className="flex flex-col gap-2 rounded-lg border border-line p-3" data-testid="lora-library">
    <div className="flex items-center justify-between gap-2">
      <p className="text-xs font-medium">{t('ui.comfy.loraLibrary')}{entries.length ? ' · ' + entries.length : ''}</p>
      <button type="button" className="rounded-md border border-line px-2 py-1 text-xs"
        disabled={busy || !entries.length} onClick={() => { setNotice(''); setNaming(true); }}>{t('ui.comfy.loraRebuild')}</button>
      <button type="button" onClick={() => setOpen((value) => !value)} className="rounded-md border border-line px-2 py-1 text-xs">
        {open ? t('ui.comfy.loraCollapse') : t('ui.comfy.loraExpand')}
      </button>
      <button type="button" disabled={busy} onClick={() => void refresh()}
        className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs disabled:opacity-50">
        <RefreshCw size={12} />{busy ? t('ui.comfy.loraSyncing') : t('ui.comfy.loraRefresh')}
      </button>
    </div>
    {naming && <LoraAliasDialog entries={entries} libraryKey={libraryKey} onClose={() => setNaming(false)}
      onApplied={(count, total) => {
        setNotice(t('ui.comfy.aliasApplied', { count, total }));
        setNaming(false);
      }} />}
    {notice && <p role="status" className="text-xs text-text-muted">{notice}</p>}
    {open && <>{!entries.length && <p className="text-xs text-text-subtle">{t('ui.comfy.loraEmpty')}</p>}
    {entries.map((entry) => <div key={entry.id} className="flex flex-col gap-1 border-t border-line pt-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <input key={entry.alias} defaultValue={entry.alias ?? ''} placeholder={loraLabel(entry)} aria-label={t('ui.comfy.loraAlias')}
          onBlur={(event) => {
            const alias = event.target.value.trim();
            if (alias !== (entry.alias ?? '')) annotate(libraryKey, entry.id, { alias, aliasSource: 'manual' });
          }}
          className="min-w-40 flex-1 rounded-md border border-line bg-transparent px-2 py-1" />
        {(() => { const kind = mediaKindOf(entry.baseModel); return <span className="rounded bg-raised px-1.5 py-0.5 text-text-muted">
          {kind === 'video' ? t('ui.comfy.loraVideo') : kind === 'image' ? t('ui.comfy.loraImage') : t('ui.comfy.loraKindUnknown')}
        </span>; })()}
        {entry.baseModel && <span className="rounded bg-raised px-1.5 py-0.5 text-text-muted">{entry.baseModel}</span>}
        <span className="truncate text-text-subtle" title={entry.file}>{entry.file}</span>
        {library?.missing.includes(entry.id) && <span className="flex items-center gap-1 text-warning"><AlertTriangle size={12} />{t('ui.comfy.loraMissing')}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {entry.tags.map((tag) => <span key={tag} className="flex items-center gap-1 rounded-full bg-raised px-2 py-0.5">
          {tag}
          <button type="button" title={t('ui.comfy.loraRemoveTag')}
            onClick={() => annotate(libraryKey, entry.id, { tags: entry.tags.filter((value) => value !== tag) })}
            className="text-text-subtle hover:text-danger">×</button>
        </span>)}
        <input value={drafts[entry.id] ?? ''} placeholder={t('ui.comfy.loraAddTag')} aria-label={t('ui.comfy.loraAddTag')}
          onChange={(event) => setDrafts((current) => ({ ...current, [entry.id]: event.target.value }))}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            const value = (drafts[entry.id] ?? '').trim();
            if (!value) return;
            annotate(libraryKey, entry.id, { tags: [...entry.tags, value] });
            setDrafts((current) => ({ ...current, [entry.id]: '' }));
          }}
          className="w-28 rounded-md border border-line bg-transparent px-2 py-0.5" />
      </div>
    </div>)}
    </>}
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
  </div>;
}
