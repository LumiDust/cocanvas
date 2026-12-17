import { lookupLoraReference } from '@/features/channels/application/loraReference';
import { resolveModelMode } from '@/features/channels/application/modelModes';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UiButton, UiModal, UiSelect } from '@/components/ui';
import { useChatModelCatalog } from '@/features/canvas/application/chatModelCatalog';
import { resolveNativeChannelModel } from '@/features/channels/application/channelService';
import { AliasResponseError, isManualAlias, proposeAliases, type AliasChange } from '@/features/channels/application/loraAliases';
import type { LoraEntry } from '@/features/channels/application/loraCatalog';
import { useLoraLibraryStore } from '@/features/channels/store/loraLibraryStore';

export function LoraAliasDialog({ entries, libraryKey, onClose, onApplied }: {
  entries: LoraEntry[];
  libraryKey: string;
  onClose(): void;
  onApplied(count: number, total: number): void;
}) {
  const { t, i18n } = useTranslation();
  const models = useChatModelCatalog().filter(item => {
    if (!item.usable) return false;
    const channel = resolveNativeChannelModel(item.id);
    return channel && (channel.model.modes ? channel.model.modes.some(mode => mode.operation === 'chat') : channel.model.operations.includes('chat'));
  });
  const [model, setModel] = useState(models.length ? '' : 'rules');
  const [search, setSearch] = useState(false);
  const channel = model && model !== 'rules' ? resolveNativeChannelModel(model) : null;
  const chatMode = channel?.model.modes?.find(mode => mode.operation === 'chat');
  const resolved = channel && chatMode ? resolveModelMode(channel.model, chatMode.id) : undefined;
  const template = (resolved?.operationSpec ?? channel?.profile?.operations.chat)?.template;
  const field = template && typeof template === 'object' && !Array.isArray(template) ? template.web_search : undefined;
  const canSearch = field === '{{chatPayload.web_search}}' || (field === '{{param.web_search}}'
    && (resolved?.params ?? channel?.model.params)?.some(param => param.key === 'web_search' && param.type === 'boolean'));
  const [includeManual, setIncludeManual] = useState(false);
  const [busy, setBusy] = useState(false);
  const [missed, setMissed] = useState(0);
  const [error, setError] = useState('');
  const [changes, setChanges] = useState<AliasChange[] | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const eligible = entries.filter(entry => includeManual || !isManualAlias(entry));
  const selected = changes?.filter(change => !skip.has(change.id)) ?? [];
  const ready = model === 'rules' || models.some(item => item.id === model);
  function reset() { setMissed(0); setChanges(null); setSkip(new Set()); setError(''); }
  async function generate() {
    if (controller.current || !ready || !eligible.length) return;
    const current = new AbortController();
    controller.current = current;
    reset();
    setBusy(true);
    try {
      let skipped = 0;
      const result = await proposeAliases(eligible, model === 'rules' ? '' : model, i18n.language, current.signal,
        count => { skipped += count; }, !!canSearch && search);
      if (!current.signal.aborted) {
        setMissed(skipped);
        setChanges(result);
      }
    } catch (cause) {
      if (current.signal.aborted) return;
      if (cause instanceof AliasResponseError) {
        setError(t('ui.comfy.' + cause.code));
      } else {
        const failure = cause as { category?: string; status?: number } | null;
        const category = failure?.category ?? '';
        const status = typeof failure?.status === 'number' ? 'HTTP ' + failure.status : '';
        const kind = ['auth', 'credential', 'balance', 'not_found', 'rate_limit', 'timeout', 'network', 'upstream', 'moderation', 'parse'].includes(category) ? category : '';
        setError(t('ui.comfy.aliasFailed', { detail: [status, kind].filter(Boolean).join(' · ') }));
      }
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
        <div className="min-w-0 flex-1">
          <UiSelect aria-label={t('ui.comfy.aliasModel')} disabled={busy} value={model}
            onChange={event => { reset(); setSearch(false); setModel(event.target.value); }}>
            <option value="" disabled>{t('ui.comfy.aliasModel')}</option>
            {models.map(item => <option key={item.id} value={item.id}>{item.providerLabel} · {item.modelId}</option>)}
            <option value="rules">{t('ui.comfy.aliasRules')}</option>
          </UiSelect>
        </div>
        <UiButton size="sm" variant="secondary" loading={busy} disabled={busy || !ready || !eligible.length}
          onClick={() => void generate()}>{t('ui.comfy.aliasPreview', { count: eligible.length })}</UiButton>
      </div>
      <p className="text-text-muted">{t(!models.length ? 'ui.comfy.aliasNoModel' : model === 'rules' ? 'ui.comfy.aliasLocal' : 'ui.comfy.aliasPrivacy')}</p>
      <p className="text-text-muted">{t('ui.comfy.aliasRefs', { count: eligible.filter(item => lookupLoraReference(item.file)).length, total: eligible.length })}</p>
      {model && model !== 'rules' && (canSearch ? <label className="flex items-center gap-2">
        <input type="checkbox" checked={search} disabled={busy} onChange={event => { reset(); setSearch(event.target.checked); }} />
        {t('ui.comfy.aliasSearch')}
      </label> : <p className="text-text-muted">{t('ui.comfy.aliasNoSearch')}</p>)}
      {entries.some(isManualAlias) && <label className="flex items-center gap-2">
        <input type="checkbox" disabled={busy} checked={includeManual} onChange={event => { reset(); setIncludeManual(event.target.checked); }} />
        {t('ui.comfy.aliasManual')}
      </label>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {missed > 0 && <p role="status" className="text-warning">{t('ui.comfy.aliasPartial', { count: missed })}</p>}
      {!missed && changes?.length === 0 && <p role="status">{t('ui.comfy.aliasSame')}</p>}
      {!!changes?.length && <div className="ui-scrollbar max-h-[44vh] overflow-y-auto">
        {changes.map(change => <label key={change.id} className="grid grid-cols-[16px_1fr_1fr] items-center gap-3 border-t border-line py-2">
          <input type="checkbox" checked={!skip.has(change.id)} onChange={() => {
            const next = new Set(skip);
            if (next.has(change.id)) next.delete(change.id); else next.add(change.id);
            setSkip(next);
          }} />
          <span className="min-w-0 break-all">{change.alias}<span className="block truncate text-text-muted" title={change.file}>{change.file}</span></span>
          <span className="min-w-0 break-words"><strong>{change.next}</strong>
            <span className="block text-text-muted">{lookupLoraReference(change.file)?.description}</span>
          </span>
        </label>)}
      </div>}
    </div>
  </UiModal>;
}
