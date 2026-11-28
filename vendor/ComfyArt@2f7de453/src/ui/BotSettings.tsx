import { useEffect, useRef, useState } from 'react'
import { useValue } from 'tldraw'

import { botConfigurationAtom, botEnabledAtom, probeSettings, providersAtom, refreshBot, saveSettings, settingsAtom, type BotConfiguration, type BotSettings as Settings } from '../bot'
import { errorText } from '../jobs'
import { botSettingsOpenAtom } from './AgentPicker'
import { Modal } from './Modal'
import { t } from '../i18n'

const TEXT_FIELDS: [string, string, string][] = [
  ['bot-dsh-bridge-descriptor', 'DSH 桥描述文件', '例如 E:/Projects/cocanvas/.runtime/dsh-bridge.json；留空用默认位置'],
  ['bot-local-llm-url', t('botSettings.localLlmUrl'), t('botSettings.localLlmUrlHint')],
  ['bot-hermes-ssh-host', t('botSettings.hermesSshHost'), t('botSettings.hermesSshHostHint')],
  ['bot-hermes-profile', t('botSettings.hermesProfile'), t('botSettings.hermesProfileHint')],
  ['bot-comfy-mcp-command', t('botSettings.comfyMcpCommand'), t('botSettings.leaveEmptyToFindComfy')],
]
const SWITCHES: [string, string][] = [
  ['enable-mcp', t('botSettings.enableMcpLetTheAgent')],
  ['enable-bot', t('botSettings.enableAgentUseCommandLine')],
]
const FLAGS: [string, string][] = [
  ['bot-enable-comfy-mcp', t('botSettings.alsoMountTheOfficialComfy')],
]

function agentState(row: BotConfiguration['providers'][number], enabled: boolean): string {
  if (row.chat_supported === false) return row.installed ? '已安装，待适配' : '未检测到安装'
  if (!row.available) return row.detail ? '未连接' : t('botSettings.unavailable')
  return enabled ? '已连接' : '已连接，但 Agent 未启用'
}

export function BotSettings({ onError }: { onError: (msg: string) => void }) {
  const open = useValue(botSettingsOpenAtom)
  const providers = useValue(providersAtom)
  const configuration = useValue(botConfigurationAtom)
  const enabled = useValue(botEnabledAtom)
  const [draft, setDraft] = useState<Settings>({})
  const [probe, setProbe] = useState<BotConfiguration | null>(null)
  const [probing, setProbing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)
  const lifetime = useRef(0)
  const draftVersion = useRef(0)
  const dirty = useRef(false)

  useEffect(() => {
    if (!open) return
    const current = ++lifetime.current
    dirty.current = false; draftVersion.current++
    setDraft(settingsAtom.get()); setProbe(null); setNotice(''); setSaving(false); setLoading(true)
    void refreshBot().then(() => { if (current === lifetime.current && !dirty.current) setDraft(settingsAtom.get()) }).catch((e) => { if (current === lifetime.current) setNotice(errorText(e)) }).finally(() => { if (current === lifetime.current) setLoading(false) })
    return () => { lifetime.current++; draftVersion.current++ }
  }, [open])

  if (!open) return null
  const close = () => botSettingsOpenAtom.set(false)
  const edited = (patch: Settings) => { dirty.current = true; draftVersion.current++; setNotice(''); setProbe(null); setDraft({ ...draft, ...patch }) }
  const runProbe = async () => {
    const current = lifetime.current, version = draftVersion.current
    setProbing(true); setNotice('')
    try { const result = await probeSettings(draft); if (current === lifetime.current && version === draftVersion.current) setProbe(result) }
    catch (e) { if (current === lifetime.current && version === draftVersion.current) setNotice(errorText(e)) }
    finally { if (current === lifetime.current) setProbing(false) }
  }
  const save = () => {
    const current = lifetime.current
    setSaving(true)
    void saveSettings(draft)
      .then(() => { if (current === lifetime.current) { setProbe(null); setNotice('设置已保存，提供方与模型目录已刷新。') }; return refreshBot() })
      .then(() => { if (current === lifetime.current) close() })
      .catch((e) => { if (current === lifetime.current) setNotice(errorText(e)); onError(errorText(e)) })
      .finally(() => { if (current === lifetime.current) setSaving(false) })
  }
  const facts = probe ?? configuration
  const selected = String(draft['bot-provider'] || facts?.selected_provider || 'dsh-workbench')
  const selectedRow = facts?.providers.find((p) => p.id === selected)
  const modelKey = 'bot-model-' + selected
  const modelOptions = selectedRow?.model_options ?? (selectedRow?.models ?? []).map((value) => ({ value, label: value, group: '' }))
  const isPending = (row: BotConfiguration['providers'][number]) => row.chat_supported === false

  return (
    <Modal title={t('botSettings.agentSettings')} className="ca-rename cc-agent-settings" onClose={close}>
      <div className="ca-rename__body">
        <div className="ca-gen__label">启用状态</div>
        {SWITCHES.map(([key, label]) => (
          <label key={key} className="ca-notice__push">
            <input type="checkbox" name={key} checked={!!draft[key]} onChange={(e) => edited({ [key]: e.target.checked })} />
            <span>{label}</span>
          </label>
        ))}
        <div className="ca-chat__hint">{probe ? '以下为草稿检测，尚未保存。' : dirty.current ? '配置已修改，尚未保存。连接目录仍是已保存配置的最近检测；可点击检测草稿连接更新。' : enabled ? 'Agent 已启用。' : 'Agent 尚未启用；未启用的连接不会用于对话。'}</div>

        <div className="ca-gen__label">本机提供方与连接检测</div>
        <div className="cc-agent-detection" aria-label="原 Agent 配置检测目录">
          {(facts?.providers ?? providers).map(row => <div key={row.id} data-provider={row.id} data-available={row.available}><span><b>{row.label}</b><small>{row.version || row.detail || '尚无检测详情'}</small></span><em>{agentState(row, enabled === true)}</em></div>)}
          {!(facts?.providers ?? providers).length && <p>{loading ? '正在读取本机配置与连接…' : '尚无检测结果，点击检测草稿连接重试。'}</p>}
        </div>
        <label className="ca-rename__field">
          <span>Agent</span>
          <select className="ca-panel__input" name="bot-provider" value={selected} onChange={(e) => edited({ 'bot-provider': e.target.value })}>
            {!(facts?.providers ?? providers).some(row => row.id === selected) && <option value={selected}>{selected}（已保存，当前未检测到）</option>}
            {(facts?.providers ?? providers).map((row) => (
              <option key={row.id} value={row.id} disabled={isPending(row)}>{row.label} — {agentState(row, !!draft['enable-mcp'] && !!draft['enable-bot'])}</option>
            ))}
          </select>
        </label>
        {selectedRow && <div className="ca-chat__hint">{dirty.current || probe ? '草稿目标：' : '已保存目标：'}{agentState(selectedRow, !!draft['enable-mcp'] && !!draft['enable-bot'])}{selectedRow.version ? ' · ' + selectedRow.version : ''}{selectedRow.detail ? ' · ' + selectedRow.detail : ''}</div>}
        {(modelOptions.length > 0 || !!draft[modelKey]) && (
          <label className="ca-rename__field">
            <span>模型</span>
            <select className="ca-panel__input" name={modelKey} value={String(draft[modelKey] ?? '')} onChange={(e) => edited({ [modelKey]: e.target.value })}>
              <option value="">跟随智能体默认模型</option>
              {!!draft[modelKey] && !modelOptions.some(o => o.value === String(draft[modelKey])) && <option value={String(draft[modelKey])}>{String(draft[modelKey])}（当前选择，最近检测目录未列出）</option>}
              {[...new Set(modelOptions.map(o => o.group || '可用模型'))].map(group => <optgroup key={group} label={group}>{modelOptions.filter(o => (o.group || '可用模型') === group).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>)}
            </select>
          </label>
        )}
        {(facts?.diagnostics ?? []).map((d) => <div key={String(d.setting) + String(d.code)} className="ca-chat__hint" role="status">{String(d.message)}</div>)}

        {TEXT_FIELDS.filter(([key]) => key === 'bot-dsh-bridge-descriptor' || (selected === 'local-llm' && key === 'bot-local-llm-url')).map(([key, label, hint]) => (
          <label key={key} className="ca-rename__field">
            <span>{label}</span>
            <input className="ca-panel__input" name={key} value={String(draft[key] ?? '')} placeholder={hint} onChange={(e) => edited({ [key]: e.target.value })} onKeyDown={(e) => e.stopPropagation()} />
          </label>
        ))}
        {selected === 'dsh-workbench' && selectedRow?.available && selectedRow.version !== 'bridge-v2' && <p className="ca-chat__hint" role="status">旧桥已连接，模型目录可读取；新工作区与双端管理需你择机重载 DSH。保存这里的配置不会重启 DSH。</p>}
        <details className="cc-agent-advanced"><summary>其它提供方与工具的兼容配置</summary>
          {TEXT_FIELDS.filter(([key]) => key !== 'bot-dsh-bridge-descriptor' && !(selected === 'local-llm' && key === 'bot-local-llm-url')).map(([key, label, hint]) => <label key={key} className="ca-rename__field"><span>{label}</span><input className="ca-panel__input" name={key} value={String(draft[key] ?? '')} placeholder={hint} onChange={e => edited({[key]:e.target.value})} /></label>)}
        </details>
        <div className="ca-rename__foot">
          <button type="button" className="ca-panel__secondary" disabled={probing || saving || loading} onClick={() => void runProbe()}>{probing ? '正在检测…' : '检测草稿连接'}</button>
        </div>
        {FLAGS.map(([key, label]) => (
          <label key={key} className="ca-notice__push">
            <input type="checkbox" name={key} checked={!!draft[key]} onChange={(e) => edited({ [key]: e.target.checked })} />
            <span>{label}</span>
          </label>
        ))}
        <label className="ca-rename__field">
          <span>{t('botSettings.ocrEngine')}</span>
          <select className="ca-panel__input" value={String(draft['ocr-engine'] ?? 'local')} onChange={(e) => edited({ 'ocr-engine': e.target.value })}>
            <option value="local">{t('botSettings.ocrLocal')}</option>
            <option value="agent">{t('botSettings.ocrAgent')}</option>
          </select>
        </label>
        <div className="ca-chat__hint">{t('botSettings.claudeCodeCodexQwenCode')}</div>
        {notice && <div className="ca-chat__hint" role="alert">{notice}</div>}
        <div className="ca-panel__foot">
          <button type="button" className="ca-panel__secondary" onClick={close}>{t('common.cancel')}</button>
          <button type="button" className="ca-panel__primary" disabled={saving || loading || !Object.keys(draft).length} onClick={save}>{saving ? '正在保存…' : t('common.save')}</button>
        </div>
      </div>
    </Modal>
  )
}
