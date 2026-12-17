import { referenceCounts } from '@/features/channels/application/comfyImageSlots';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UiButton, UiModal } from '@/components/ui';
import { useCustomProvidersStore, type CustomProviderConfig } from '@/stores/customProvidersStore';
import { createComfyProviderTransport } from '@/features/canvas/infrastructure/comfyProviderTransport';
import { readComfyUIWorkflows } from '@/features/channels/application/comfyWorkflows';
import { inspectSavedWorkflow, scanWorkflows, type Candidate } from '@/features/channels/application/comfyDiscovery';
import { asRecord } from '@/features/channels/adapters/comfyui/workflow';

export function ComfyDiscoveryDialog({ provider, onClose, onImported }: {
  provider: CustomProviderConfig; onClose(): void; onImported(count: number): void;
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<Candidate[]>([]);
  const [selected, setSelected] = useState(new Set<string>());
  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [category, setCategory] = useState('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    const abort = new AbortController();
    setBusy(true);
    setError('');
    setSelected(new Set());
    setRows([]);
    async function scan() {
      const transport = createComfyProviderTransport(provider);
      const result = await scanWorkflows(path => transport.json(path, 'GET'),
        readComfyUIWorkflows(provider).workflows, abort.signal);
      if (!abort.signal.aborted) setRows(result);
    }
    void scan().catch(() => { if (!abort.signal.aborted) setError('scanFailed'); })
      .finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [provider, revision]);

  async function local(files: File[]) {
    if (!files.length) return;
    setError('');
    setBusy(true);
    try {
      const info = asRecord(await createComfyProviderTransport(provider).json('/object_info', 'GET'));
      if (!info) throw new Error();
      const saved = readComfyUIWorkflows(provider).workflows;
      const additions: Candidate[] = [];
      for (const file of files) {
        const path = file.name;
        if (rows.some(row => row.path === path && row.workflow) || additions.some(row => row.path === path)) continue;
        if (saved.some(w => w.config.sourcePath === path || w.name.toLowerCase() + '.json' === path.toLowerCase())) {
          additions.push({ path, reason: 'scanExisting' });
          continue;
        }
        try {
          if (file.size > 8 * 1024 * 1024) throw new Error();
          additions.push(inspectSavedWorkflow(path, JSON.parse(await file.text()), info));
        } catch { additions.push({ path, reason: 'scanInvalid' }); }
      }
      setRows([...additions, ...rows.filter(row => !additions.some(item => row.path === item.path))]);
      setQuery('');
      setCategory('');
    } catch { setError('scanFailed'); } finally { setBusy(false); }
  }

  function changeVideo(row: Candidate, id: string, file: string) {
    const next = row.chooseVideo?.(id, file);
    if (!next) return;
    setRows(rows.map(item => item === row ? {
      ...next, preview: row.preview, category: row.category, skippedVideo: row.skippedVideo || file === ':skip',
      restore: row.restore ?? row,
    } : item));
    toggle([row.path], false);
  }
  const visible = rows.filter(row => (!category || category === row.category) && row.path.toLowerCase().includes(query.trim().toLowerCase()));
  const ready = visible.filter(row => row.reason === 'scanReady');
  const all = ready.length > 0 && ready.every(row => selected.has(row.path));
  function toggle(paths: string[], checked: boolean) {
    const next = new Set(selected);
    paths.forEach(path => checked ? next.add(path) : next.delete(path));
    setSelected(next);
  }
  function bind(row: Candidate, value: string) {
    const binding = row.prompts?.[Number(value)];
    if (!value || !binding || !row.workflow) return;
    const { nodeId, input } = binding;
    const config = row.workflow.config;
    const workflow = { ...row.workflow, config: { ...config, bindings: { ...config.bindings, prompt: { nodeId, input } } } };
    setRows(rows.map(item => item === row ? { ...item, workflow, reason: 'scanReady' } : item));
    toggle([row.path], true);
  }
  async function save() {
    const chosen = rows.flatMap(row => selected.has(row.path) && row.reason === 'scanReady' && row.workflow ? [row.workflow] : []);
    if (!chosen.length || saving) return;
    setSaving(true);
    try {
      await useCustomProvidersStore.getState().importComfyWorkflows(provider.id, chosen);
      onImported(chosen.length);
    } catch { setError('scanSaveError'); } finally { setSaving(false); }
  }
  return <UiModal isOpen title={t('ui.comfy.scan')} description={t('ui.comfy.scanHint')}
    widthClassName="w-[min(760px,calc(100vw-48px))]" onClose={() => { if (!saving) onClose(); }}
    footer={<>
      <UiButton variant="ghost" disabled={saving} onClick={onClose}>{t('common.cancel')}</UiButton>
      <UiButton loading={saving} disabled={!selected.size || busy || saving} onClick={() => void save()}>
        {t('ui.comfy.scanImport', { count: selected.size })}
      </UiButton>
    </>}>
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <input className="ui-input min-w-0 flex-1" placeholder={t('ui.comfy.scanFilter')} value={query} onChange={e => setQuery(e.target.value)} />
        <select className="ui-input max-w-[130px]" aria-label={t('ui.comfy.scanCategory')} value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">{t('ui.comfy.scanCategory')}</option>
          {['scanImageGen','scanVideoGen','scanMotion','scanProcess','scanCompare'].map(key =>
            <option key={key} value={key}>{t('ui.comfy.' + key)}</option>)}
        </select>
        <UiButton size="sm" variant="secondary" disabled={busy || saving} onClick={() => setRevision(revision + 1)}>{t('ui.comfy.scanAgain')}</UiButton>
        <label className="cursor-pointer rounded-md border border-line px-3 py-2">{t('ui.comfy.scanFiles')}
          <input className="sr-only" type="file" multiple accept=".json" disabled={busy || saving}
            onChange={e => { void local(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
        </label>
      </div>
      {error && <p role="alert" className="text-danger">{t('ui.comfy.' + error)}</p>}
      {busy ? <p role="status">{t('ui.comfy.scanBusy')}</p> : <>
        <label className="flex items-center gap-2 font-medium">
          <input type="checkbox" disabled={!ready.length || saving} checked={all} onChange={e => toggle(ready.map(row => row.path), e.target.checked)} />
          {t('ui.comfy.scanAll', { count: ready.length, total: visible.length })}
        </label>
        <div className="ui-scrollbar max-h-[48vh] divide-y divide-line overflow-y-auto">
          {!visible.length && <p className="py-4 text-text-muted">{t('ui.comfy.scanEmpty')}</p>}
          {visible.map(row => <div className="py-2.5" key={row.path}>
            <label className="flex items-center gap-3">
              <input type="checkbox" checked={selected.has(row.path)} disabled={saving || row.reason !== 'scanReady'}
                onChange={e => toggle([row.path], e.target.checked)} />
              <span className="min-w-0 flex-1 break-all">{row.path}</span>
              {row.category && <span className="text-text-muted">{t('ui.comfy.' + row.category)}</span>}
              <span className={row.reason === 'scanReady' ? 'font-medium text-primary' : 'text-text-muted'}>{t('ui.comfy.' + row.reason)}</span>
            </label>
            {row.workflow && <p className="ml-7 text-text-subtle">{t('ui.comfy.scanInputs', {
              ...referenceCounts(row.workflow.config), loras: row.workflow.config.bindings?.loras?.length ?? 0,
            })}</p>}
            {!!row.minImages && <p className="ml-7 text-text-muted">{t('ui.comfy.scanImageReq', { count: row.minImages })}</p>}
            {row.continuationCopy && <p className="ml-7 text-primary">{t('ui.comfy.scanContinuationCopy')}</p>}
            {row.preview && <p className="ml-7 text-primary">{t('ui.comfy.scanPreview')}</p>}
            {row.shared && <p className="ml-7 text-text-subtle">{t('ui.comfy.scanShared')}</p>}
            {row.appended && <p className="ml-7 text-text-subtle">{t('ui.comfy.scanAppend')}</p>}
            {row.skippedVideo && <p className="ml-7">{t('ui.comfy.scanSkipped')}</p>}
            {row.videos?.map(video => <label key={video.id} className="mt-2 ml-7 flex items-center gap-2">
              {t('ui.comfy.scanVideoLabel', { id: video.id })}
              <select className="ui-input min-w-0 flex-1" disabled={saving} value={video.files.includes(video.current) ? video.current : ''}
                onChange={e => changeVideo(row, video.id, e.target.value)}>
                <option value="">{t('ui.comfy.scanVideoInput')}</option>
                {video.optional && <option value=":skip">{t('ui.comfy.scanSkipVideo')}</option>}
                {video.files.map(file => <option key={file} value={file}>{file}</option>)}
              </select>
            </label>)}
            {!!row.videos?.length && <p className="ml-7 text-text-subtle">{t('ui.comfy.scanCanvasVideoHint')}</p>}
            {row.restore && <button type="button" className="ml-7 text-primary" disabled={saving} onClick={() => {
              setRows(rows.map(item => item === row ? row.restore! : item));
              toggle([row.path], false);
            }}>{t('ui.comfy.scanReset')}</button>}
            {row.detail && <p className="ml-7 break-all text-text-subtle">{row.detail}</p>}
            {!!row.prompts?.length && <select className="ui-input mt-2 ml-7 max-w-[85%]" disabled={saving} value={row.workflow?.config.bindings?.prompt ? String(row.prompts.findIndex(p => p.nodeId === row.workflow?.config.bindings?.prompt?.nodeId && p.input === row.workflow.config.bindings.prompt.input)) : ''} onChange={e => bind(row, e.target.value)}>
              <option value="" disabled>{t('ui.comfy.scanPick')}</option>
              {row.prompts.map((option, i) => <option key={i} value={i}>{option.label}</option>)}
            </select>}
          </div>)}
        </div>
      </>}
    </div>
  </UiModal>;
}
