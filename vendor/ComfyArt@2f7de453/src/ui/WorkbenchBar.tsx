import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../comfy'
import { botConfigurationAtom, botEnabledAtom, loadProviders } from '../bot'
import { useValue } from 'tldraw'
import { projectSettingsOpenAtom } from './ProjectSettings'
import { botSettingsOpenAtom } from './AgentPicker'
import { createWorkbenchClient, runtimeLabel, type WorkbenchState } from '../workbenchState'
import './WorkbenchBar.css'

const client = createWorkbenchClient(api)

/** Read-only connection and workspace facts; every edit lives in the original project and Agent dialogs. */
export function WorkbenchBar({ projectId }: { projectId: string }) {
  const [state, setState] = useState<WorkbenchState | null>(null)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const epoch = useRef(0)
  const enabled = useValue(botEnabledAtom)
  const configuration = useValue(botConfigurationAtom)

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const current = ++epoch.current
    setLoading(true)
    try {
      const next = await client.read(projectId, signal ?? AbortSignal.timeout(15000))
      if (current !== epoch.current || signal?.aborted) return
      setState(next); setError('')
    } catch (e) {
      if (current === epoch.current && !signal?.aborted) { setState(null); setError(e instanceof Error ? e.message : String(e)) }
    } finally { if (current === epoch.current) setLoading(false) }
  }, [projectId])

  useEffect(() => {
    const controller = new AbortController()
    void loadProviders().catch(() => {})
    void refresh(controller.signal)
    const sync = () => { void loadProviders().catch(() => {}); void refresh(controller.signal) }
    window.addEventListener('focus', sync)
    window.addEventListener('cocanvas-workspace-changed', sync)
    window.addEventListener('cocanvas-configuration-changed', sync)
    return () => { controller.abort(); epoch.current++; window.removeEventListener('focus', sync); window.removeEventListener('cocanvas-workspace-changed', sync); window.removeEventListener('cocanvas-configuration-changed', sync) }
  }, [projectId, refresh])

  const dsh = state?.agents.find(a => a.id === 'dsh-workbench')
  const selected = configuration?.providers.find(p => p.id === configuration.selected_provider)
  const agentReady = configuration?.agent_ready ?? (enabled === true && !!selected?.available && selected.chat_supported !== false)
  const agentLabel = enabled === false ? '未启用' : selected?.chat_supported === false ? '待适配' : configuration?.connection_ready && !agentReady ? '配置待修正' : agentReady ? '已就绪' : '未连接'
  const workspace = state?.workspace
  const workspaceReady = !!workspace?.chosen && workspace.exists
  const openAgent = () => { setOpen(false); botSettingsOpenAtom.set(true) }
  const openProject = () => { setOpen(false); projectSettingsOpenAtom.set(true) }

  return <section className="cc-connections" aria-label="共绘连接与工作区" onPointerDown={e => e.stopPropagation()} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setOpen(false) }}>
    <div className="cc-connections__bar">
      <strong className="cc-connections__brand">共绘</strong>
      <button type="button" className="cc-connections__workspace" onClick={() => projectId ? openProject() : undefined} disabled={!projectId} title={workspace?.path || (projectId ? '在项目设置中选择工作区' : '打开项目后设置')}>
        工作区：{!projectId ? '打开项目后设置' : workspaceReady ? workspace?.name || workspace?.path.split(/[\\/]/).pop() : '待选择'}
      </button>
      <span className="cc-connections__fact" data-ready={agentReady} title={enabled === false ? '项目助手未启用：在 Agent 设置里启用并保存' : selected?.detail ?? dsh?.detail}>
        <i aria-hidden="true" />智能体 {loading || enabled === null ? '检测中' : agentLabel}
      </span>
      <span className="cc-connections__fact" data-ready={!!state?.backend.reachable} title={state?.backend.url}><i aria-hidden="true" />ComfyUI {loading ? '检测中' : state?.backend.reachable ? '已连接' : '未连接'}</span>
      <button type="button" className="cc-connections__settings" aria-expanded={open} aria-controls="cc-workbench-facts" onClick={() => setOpen(v => !v)}>连接详情</button>
    </div>
    {open && <div className="cc-connections__panel" id="cc-workbench-facts" role="region" aria-label="共绘连接详情">
      <header><h2>连接详情</h2><button type="button" onClick={() => setOpen(false)} aria-label="关闭连接详情">×</button></header>
      <p>设置都在原有入口：Agent 设置负责启用、桥路径与检测；项目设置负责项目名称与工作区。</p>
      <div className="cc-connections__runtimes">
        {(state?.agents ?? []).map(agent => <div key={agent.id}><span><b>{agent.label}</b><small>{agent.version || agent.detail}</small></span><em data-ready={agent.available && agent.chat_supported !== false}>{runtimeLabel(agent)}</em></div>)}
        {enabled === false && <p>项目助手尚未启用。启用 MCP 与 Agent 并保存后，这里的连接事实才代表可对话状态。</p>}
        {state && !state.backend.reachable && <p>生成服务未连接。请自行启动 ComfyUI（{state.backend.url}）；画布与项目保存仍可使用。</p>}
        {configuration?.diagnostics?.map((d, i) => <p key={String(d.code) + i} className="cc-connections__hint">{d.message}</p>)}
      </div>
      <div className="cc-connections__actions">
        <button type="button" onClick={openAgent}>打开 Agent 设置</button>
        {projectId && <button type="button" onClick={openProject}>打开项目设置</button>}
        <button type="button" disabled={loading} onClick={() => { void loadProviders().catch(() => {}); void refresh() }}>{loading ? '正在检测…' : '重新检测'}</button>
      </div>
      {error && <p className="cc-connections__error" role="alert">{error}</p>}
    </div>}
  </section>
}
