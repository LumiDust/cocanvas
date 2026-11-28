import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { api } from '../comfy'
import { createWorkbenchClient, runtimeLabel, type WorkbenchState, type WorkspaceChoice } from '../workbenchState'
import './WorkbenchBar.css'

const client = createWorkbenchClient(api)

/** Connection facts never block canvas editing or start another process. */
export function WorkbenchBar({ projectId }: { projectId: string }) {
  const [state, setState] = useState<WorkbenchState | null>(null)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [confirmation, setConfirmation] = useState<WorkspaceChoice | null>(null)
  const dirty = useRef(false)
  const epoch = useRef(0)
  const mountedProject = useRef(projectId)
  mountedProject.current = projectId

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const current = ++epoch.current
    setLoading(true)
    try {
      const next = await client.read(projectId, signal ?? AbortSignal.timeout(15000))
      if (current !== epoch.current || signal?.aborted) return
      setState(next); setError('')
      if (!dirty.current) { setName(next.workspace.name ?? ''); setPath(next.workspace.path) }
    } catch (e) {
      if (current === epoch.current && !signal?.aborted) { setState(null); setError(e instanceof Error ? e.message : String(e)) }
    } finally { if (current === epoch.current) setLoading(false) }
  }, [projectId])

  useEffect(() => {
    dirty.current = false; setState(null); setConfirmation(null); setNotice('')
    const controller = new AbortController()
    void refresh(controller.signal)
    const focus = () => { void refresh(controller.signal) }
    window.addEventListener('focus', focus)
    return () => { controller.abort(); epoch.current++; window.removeEventListener('focus', focus) }
  }, [refresh])

  async function save(event?: FormEvent, confirmed = false) {
    event?.preventDefault()
    const choice = confirmed && confirmation ? { ...confirmation, create: true } : { project: projectId, name, path, create: false }
    if (choice.project !== projectId || saving) return
    setSaving(true); setError(''); setNotice('')
    try {
      const result = await client.save(choice, AbortSignal.timeout(15000))
      if (mountedProject.current !== choice.project) return
      if (result.needs_confirmation) { setConfirmation(choice); return }
      if (!result.saved) throw new Error('工作区尚未保存，请重新选择。')
      setConfirmation(null); dirty.current = false
      setNotice('已保存工作区。新对话使用此目录；已有会话保持原目录。')
      window.dispatchEvent(new CustomEvent('cocanvas-workspace-changed', { detail: { project: projectId } }))
      await refresh()
    } catch (e) { if (mountedProject.current === choice.project) setError(e instanceof Error ? e.message : String(e)) }
    finally { if (mountedProject.current === choice.project) setSaving(false) }
  }

  const dsh = state?.agents.find(a => a.id === 'dsh-workbench')
  const ready = !!dsh?.available && dsh.chat_supported !== false
  const workspaceReady = !!state?.workspace.chosen && state.workspace.exists
  const changed = (field: 'name' | 'path', value: string) => {
    dirty.current = true; setConfirmation(null); setNotice('')
    if (field === 'name') setName(value); else setPath(value)
  }

  return <section className="cc-connections" aria-label="共绘连接与工作区" onPointerDown={e => e.stopPropagation()} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setOpen(false) }}>
    <div className="cc-connections__bar">
      <strong className="cc-connections__brand">共绘</strong>
      <button type="button" className="cc-connections__workspace" onClick={() => setOpen(v => !v)} title={state?.workspace.path || '选择工作区'}>
        工作区：{!projectId ? '打开项目后设置' : workspaceReady ? state?.workspace.name || state?.workspace.path.split(/[\\/]/).pop() : '待选择'}
      </button>
      <span className="cc-connections__fact" data-ready={ready} title={dsh?.detail}><i aria-hidden="true" />智能体 {loading ? '检测中' : ready ? '已连接' : '未连接'}</span>
      <span className="cc-connections__fact" data-ready={!!state?.backend.reachable} title={state?.backend.url}><i aria-hidden="true" />ComfyUI {loading ? '检测中' : state?.backend.reachable ? '已连接' : '未连接'}</span>
      <button type="button" className="cc-connections__settings" aria-expanded={open} aria-controls="cc-workbench-settings" onClick={() => setOpen(v => !v)}>连接与工作区</button>
    </div>
    {open && <div className="cc-connections__panel" id="cc-workbench-settings" role="region" aria-label="连接与工作区设置">
      <header><h2>连接与工作区</h2><button type="button" onClick={() => setOpen(false)} aria-label="关闭连接与工作区设置">×</button></header>
      <p>画布可以独立编辑。连接智能体后可共创，连接 ComfyUI 后可生成。</p>
      <div className="cc-connections__runtimes">
        {(state?.agents ?? []).map(agent => <div key={agent.id}><span><b>{agent.label}</b><small>{agent.version || agent.detail}</small></span><em data-ready={agent.available && agent.chat_supported !== false}>{runtimeLabel(agent)}</em></div>)}
        {ready && dsh?.version !== 'bridge-v2' && <p>当前 DSH 桥尚未加载工作区与双端会话管理。请自行重启 DSH 后重新检测，原会话保持不变。</p>}
        {!loading && !ready && <p>请自行启动 DSH 并启用共绘桥，然后重新检测。已安装的 CLI 不等于已接入聊天。</p>}
        {state && !state.backend.reachable && <p>生成服务未连接。请自行启动 ComfyUI（{state.backend.url}）；画布与项目保存仍可使用。</p>}
      </div>
      <button type="button" className="cc-connections__refresh" disabled={loading || saving} onClick={() => void refresh()}>{loading ? '正在检测…' : '重新检测连接'}</button>
      {projectId ? <form onSubmit={e => void save(e)}>
        <label>工作区名称<input name="workspace-name" value={name} placeholder="例如：角色短片" maxLength={120} onChange={e => changed('name', e.target.value)} disabled={saving} /></label>
        <label>工作区绝对目录<input name="workspace-path" value={path} placeholder="E:/Projects/MyFilm" onChange={e => changed('path', e.target.value)} disabled={saving} spellCheck={false} /></label>
        <p>目录由你选择。保存仅绑定当前项目；目录不存在时会再请你确认创建。</p>
        {confirmation ? <div className="cc-connections__confirmation" role="alert"><strong>该目录尚不存在，确认创建？</strong><code>{confirmation.path}</code><div><button type="button" disabled={saving} onClick={() => void save(undefined, true)}>创建目录并使用</button><button type="button" disabled={saving} onClick={() => setConfirmation(null)}>取消创建</button></div></div> : <button type="submit" className="cc-connections__primary" disabled={saving || !name.trim() || !path.trim()}>{saving ? '正在保存…' : '使用此工作区'}</button>}
      </form> : <p>新建或打开项目后，可为该项目选择自己的工作区名称和目录。</p>}
      {error && <p className="cc-connections__error" role="alert">{error}</p>}
      {notice && <p className="cc-connections__notice" role="status">{notice}</p>}
    </div>}
  </section>
}
