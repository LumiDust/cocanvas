import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UiButton, UiModal } from '@/components/ui';
import { isManualAlias, proposeAliases, type AliasChange } from '@/features/channels/application/loraAliases';
import type { LoraEntry } from '@/features/channels/application/loraCatalog';
import { useLoraLibraryStore } from '@/features/channels/store/loraLibraryStore';

export function LoraAliasDialog({ entries, libraryKey, onClose, onApplied }: {
  entries: LoraEntry[];
  libraryKey: string;
  onClose(): void;
  onApplied(count: number, total: number): void;
}) {
  const { t, i18n } = useTranslation();
  const [includeManual, setIncludeManual] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [changes, setChanges] = useState<AliasChange[] | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const eligible = entries.filter(entry => includeManual || !isManualAlias(entry));
  const selected = changes?.filter(change => !skip.has(change.id)) ?? [];
  function reset() { setChanges(null); setSkip(new Set()); setError(''); }
  async function generate() {
    if (controller.current || !eligible.length) return;
    const current = new AbortController();
    controller.current = current;
    reset();
    setBusy(true);
    try {
      const result = await proposeAliases(eligible, '', i18n.language, current.signal);
      if (!current.signal.aborted) setChanges(result);
    } catch {
      if (!current.signal.aborted) setError(t('ui.comfy.aliasFailed'));
    } finally {
      controller.current = null;
      if (!current.signal.aborted) setBusy(false);
    }
  }
  return <UiModal isOpen title={t('ui.comfy.loraRebuild')} onClose={onClose}
    widthClassName="w-[min(680px,calc(100vw-48px))]" footer={<>
      <UiButton variant="ghost" onClick={onClose}>{t('common.cancel')}</UiButton>
      <UiButton disabled={!selected.length || busy} onClick={() => {
        const count = useLoraLibraryStore.getState().applyAliases(libraryKey, selected);
        onApplied(count, selected.length);
      }}>{t('ui.comfy.aliasApply', { count: selected.length })}</UiButton>
    </>}>
    <div className="space-y-3 text-xs">
      <div className="flex items-center gap-2">
        <p className="text-text-muted">{t('ui.comfy.aliasLocal')}</p>
        <UiButton size="sm" variant="secondary" loading={busy} disabled={busy || !eligible.length}
          onClick={() => void generate()}>{t('ui.comfy.aliasPreview', { count: eligible.length })}</UiButton>
      </div>
      {entries.some(isManualAlias) && <label className="flex items-center gap-2">
        <input type="checkbox" disabled={busy} checked={includeManual} onChange={event => { reset(); setIncludeManual(event.target.checked); }} />
        {t('ui.comfy.aliasManual')}
      </label>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {changes?.length === 0 && <p role="status">{t('ui.comfy.aliasSame')}</p>}
      {!!changes?.length && <div className="ui-scrollbar max-h-[44vh] overflow-y-auto">
        {changes.map(change => <label key={change.id} className="grid grid-cols-[16px_1fr_1fr] items-center gap-3 border-t border-line py-2">
          <input type="checkbox" checked={!skip.has(change.id)} onChange={() => {
            const next = new Set(skip);
            if (next.has(change.id)) next.delete(change.id); else next.add(change.id);
            setSkip(next);
          }} />
          <span className="min-w-0 break-all">{change.alias}<span className="block truncate text-text-muted" title={change.file}>{change.file}</span></span>
          <strong className="break-words">{change.next}</strong>
        </label>)}
      </div>}
    </div>
  </UiModal>;
}
