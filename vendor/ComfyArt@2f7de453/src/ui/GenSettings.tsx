import { useState } from 'react'
import { useValue } from 'tldraw'

import { settingsAtom } from '../bot'
import { defaultTarget } from '../comfy'
import { DURATIONS, QUALITIES, RATIOS, RESOLUTIONS, SHOTS, STYLES, VIDEO_RATIOS, VIDEO_RESOLUTIONS } from '../genOptions'
import { instancesAtom, instanceStatusAtom, targetOptions } from '../instances'
import { isInstalled, isVideo, loadModels, modelCandidates, modelInventoryAtom, modelOf, type ModelDef } from '../models'
import type { GeneratorShape } from '../shapes/GeneratorShape'
import { Chips } from './Chips'
import { t } from '../i18n'
import { Icons } from './icons'
import { Popover } from './Popover'
import { ModelPickerMenu } from './ModelPickerMenu'

const COUNTS = [1, 2, 3, 4]
const RES_LABELS: Record<string, string> = { '1K': '1K', '2K': '2K', custom: t('common.custom') }

function Dim({ label, value, onCommit }: { label: string; value: number; onCommit: (v: number) => void }) {
  const commit = (input: HTMLInputElement) => {
    const v = Math.round(Number(input.value))
    const next = input.value.trim() && Number.isFinite(v) ? Math.min(4096, Math.max(64, v)) : value
    input.value = String(next)
    if (next !== value) onCommit(next)
  }
  return (
    <label className="ca-num"><span>{label}</span><input key={value} type="number" min={64} max={4096} defaultValue={value} onBlur={(e) => commit(e.currentTarget)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur() }} /></label>
  )
}

function RatioShape({ ratio }: { ratio: string }) {
  const [a, b] = ratio.split(':').map(Number)
  const k = 14 / Math.max(a, b)
  return <span className="ca-gen__shape" style={{ width: a * k, height: b * k }} />
}

export function settingsSummary(p: GeneratorShape['props'], video: boolean) {
  const model = modelOf(p.workflow)
  if (model?.sizeMode === 'fixed') return `工作流内设置 · ${video ? `${p.duration}s` : `${p.count} 张`}`
  if (video) return `${model?.file && p.resolution === 'custom' ? `${p.cw}×${p.ch}` : `${p.ratio} · ${VIDEO_RESOLUTIONS.includes(p.resolution) ? p.resolution : VIDEO_RESOLUTIONS[0]}`} · ${p.duration}s${p.style ? ` · ${SHOTS.find(([k]) => k === p.style)?.[1]}` : ''}`
  const size = p.resolution === 'custom' ? `${p.cw}×${p.ch}` : `${p.resolution} · ${p.ratio}`
  return t('genSettings.summary', size, p.count, p.transparent ? t('genSettings.transparent') : '')
}

type Update = (patch: Partial<GeneratorShape['props']>) => void

export function SettingsPill({ p, video, quality, update }: { p: GeneratorShape['props']; video: boolean; quality: boolean; update: Update }) {
  const [open, setOpen] = useState(false)
  const summary = useValue('generation settings summary', () => settingsSummary(p, video), [p, video])
  return (
    <Popover open={open} onOpenChange={setOpen} side="top" trigger={({ open: o, toggle }) => (
      <button type="button" className="ca-gen__pill" data-open={o || undefined} onClick={toggle}><span className="ca-gen__pilltext">{summary}</span><span className="ca-gen__chev">{Icons.chevron}</span></button>
    )}>
      <GenSettings p={p} video={video} quality={quality} update={update} />
    </Popover>
  )
}

export function ModelPill({ models, model, runOn, onPick }: { models: ModelDef[]; model: ModelDef; runOn?: string; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  const inventory = useValue(modelInventoryAtom)
  const candidates = useValue('generation workflow candidates', () => [...new Map([...models, ...modelCandidates(isVideo(model.id))].map(m => [m.id, m])).values()].sort((a, b) => Number(isInstalled(b.id, runOn)) - Number(isInstalled(a.id, runOn))), [models, model.id, runOn])
  const installed = isInstalled(model.id, runOn)
  const refresh = async () => {
    if (refreshing) return
    setRefreshing(true); setRefreshError('')
    try { await loadModels() }
    catch (cause) { setRefreshError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setRefreshing(false) }
  }
  return (
    <Popover open={open} onOpenChange={setOpen} side="top" align="end" trigger={({ open: o, toggle }) => (
      <button type="button" className="ca-gen__pill ca-model-picker-trigger" data-open={o || undefined} title={model.label} aria-label="选择模型与工作流" onClick={toggle}>
        <span className="ca-gen__pilltext">{model.label}</span>{!installed && <span className="ca-model__tag">{inventory.status === 'ready' ? '未就绪' : '待检测'}</span>}<span className="ca-gen__chev">{Icons.chevron}</span>
      </button>
    )}>
      <ModelPickerMenu models={candidates} selected={model.id} video={isVideo(model.id)} inventory={refreshError ? {...inventory,status:'error',error:refreshError} : inventory} available={id => isInstalled(id, runOn)} refreshing={refreshing} onRefresh={() => void refresh()} onPick={id => { setOpen(false); onPick(id) }} />
    </Popover>
  )
}

export function RunOnPill({ runOn, onPick }: { runOn: string | null; onPick: (runOn: string | null) => void }) {
  const [open, setOpen] = useState(false)
  const targets = targetOptions(useValue(instancesAtom), useValue(instanceStatusAtom))
  useValue(settingsAtom)
  const global = targets.find(([id]) => id === defaultTarget()) ?? targets[0]
  const options: [string | null, string, string?][] = [[null, t('runOn.global', global[1])], ...targets]
  const current = options.find(([id]) => id === runOn) ?? options[0]
  return (
    <Popover open={open} onOpenChange={setOpen} side="top" align="end" trigger={({ open: o, toggle }) => (
      <button type="button" className="ca-gen__pill" data-open={o || undefined} title={t('runOn.title')} onClick={toggle}>
        <span className="ca-gen__pilltext">{current[0] === null ? global[1] : current[1]}</span><span className="ca-gen__chev">{Icons.chevron}</span>
      </button>
    )}>
      <div className="ca-menu">
        <div className="ca-gen__label">{t('runOn.title')}</div>
        {options.map(([id, label, hint]) => (
          <button key={id ?? ''} type="button" className="ca-menu__item" onClick={() => { setOpen(false); onPick(id) }}>
            <span className="ca-menu__grow">{label}</span>{hint && <span className="ca-menu__key">{hint}</span>}{id === current[0] && <span className="ca-icon">{Icons.check}</span>}
          </button>
        ))}
      </div>
    </Popover>
  )
}

export function GenSettings({ p, video, quality, update }: { p: GeneratorShape['props']; video: boolean; quality: boolean; update: Update }) {
  const model = useValue('generation workflow dimensions', () => modelOf(p.workflow), [p.workflow])
  const fixed = model?.sizeMode === 'fixed'
  const fileVideo = video && !!model?.file
  return (
    <div className="ca-menu ca-gen__settings">
      <div className="ca-gen__title">{video ? t('genSettings.videoSettings') : t('genSettings.imageSettings')}</div>
      {fixed && <p className="ca-workbench__hint" role="note">工作流内设置：尺寸由所选工作流控制。可通过“改工作流”提出调整。</p>}
      {!fixed && (!video || fileVideo) && (
        <>
          <div className="ca-gen__label">{t('genSettings.resolution')}</div>
          <Chips value={p.resolution} options={(fileVideo ? [...VIDEO_RESOLUTIONS, 'custom'] : RESOLUTIONS).map((r) => [r, RES_LABELS[r] ?? r] as [string, string])} onPick={(r) => update({ resolution: r })} gen />
          {p.resolution === 'custom' && (
            <div className="ca-style__row">
              <Dim label="W" value={p.cw} onCommit={(cw) => update({ cw })} />
              <Dim label="H" value={p.ch} onCommit={(ch) => update({ ch })} />
            </div>
          )}
        </>
      )}
      {!fixed && ((video && !fileVideo) || p.resolution !== 'custom') && (
        <>
          <div className="ca-gen__label">{t('genSettings.aspectRatio')}</div>
          <div className="ca-gen__ratios">
            {(video ? VIDEO_RATIOS : RATIOS).map((r) => (
              <button key={r} type="button" className="ca-gen__ratio" data-on={p.ratio === r || undefined} onClick={() => update({ ratio: r })}>
                <RatioShape ratio={r} />
                <span>{r}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {video && !fixed && !fileVideo && (
        <>
          <div className="ca-gen__label">{t('genSettings.resolution')}</div>
          <Chips value={VIDEO_RESOLUTIONS.includes(p.resolution) ? p.resolution : VIDEO_RESOLUTIONS[0]} options={VIDEO_RESOLUTIONS.map((r) => [r, r] as [string, string])} onPick={(r) => update({ resolution: r })} gen />
        </>
      )}
      <div className="ca-gen__label">{video ? t('common.duration') : t('genSettings.count')}</div>
      {video
        ? <Chips value={p.duration} options={DURATIONS.map((d) => [d, `${d}s`] as [number, string])} onPick={(d) => update({ duration: d })} gen />
        : <Chips value={p.count} options={COUNTS.map((n) => [n, String(n)] as [number, string])} onPick={(n) => update({ count: n })} gen />}
      {video && (
        <>
          <div className="ca-gen__label">{t('genSettings.cameraMotion')}</div>
          <Chips value={p.style} options={SHOTS.map(([k, label]) => [k, label] as [string, string])} onPick={(s) => update({ style: s })} gen />
        </>
      )}
      {!video && (
        <>
          {quality && (
            <>
              <div className="ca-gen__label">{t('genSettings.quality')}</div>
              <Chips value={p.quality} options={QUALITIES} onPick={(q) => update({ quality: q })} gen />
            </>
          )}
          <div className="ca-gen__label">{t('refModes.style')}</div>
          <Chips value={p.style} options={STYLES.map(([k, label]) => [k, label] as [string, string])} onPick={(s) => update({ style: s })} gen />
          <label className="ca-panel__row ca-gen__toggle"><span>{t('genSettings.transparentBackground')}</span><input type="checkbox" checked={p.transparent} onChange={(e) => update({ transparent: e.target.checked })} /></label>
        </>
      )}
    </div>
  )
}
