import { useEffect, useRef, useState, type FormEvent } from 'react'
import { atom, useValue, type Editor } from 'tldraw'

import { saveNow, saveStateAtom } from '../autosave'
import { api } from '../comfy'
import { createWorkbenchClient, type WorkspaceChoice, type WorkspaceEntry } from '../workbenchState'
import { Modal } from './Modal'
import { createNativeDirectoryPicker } from '../workspaceDirectories'
import './ProjectSettings.css'

export const projectSettingsOpenAtom = atom<boolean>('project settings open', false)

interface ProjectSettingsProps { editor: Editor; projectId: string; onError: (msg: string) => void }

const client = createWorkbenchClient(api)
const nativeDirectoryPicker = createNativeDirectoryPicker(api)
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

/** Mount once beside the other app dialogs; both project headers share this atom. */
export function ProjectSettings(props: ProjectSettingsProps) {
  const open = useValue(projectSettingsOpenAtom)
  return open ? <ProjectSettingsForm key={props.projectId} {...props} /> : null
}

function ProjectSettingsForm({ editor, projectId, onError }: ProjectSettingsProps) {
  const [title, setTitle] = useState(() => editor.getDocumentSettings().name)
  const [workspace, setWorkspace] = useState<WorkspaceEntry | null>(null)
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [choosingDirectory, setChoosingDirectory] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [readAttempt, setReadAttempt] = useState(0)
  const [confirmation, setConfirmation] = useState<WorkspaceChoice | null>(null)
  const lifetime = useRef<AbortController | null>(null)
  const busy = useRef(false)
  const nativePicker = useRef<AbortController | null>(null)
  const latest = useRef({ editor, projectId, onError })
  latest.current = { editor, projectId, onError }

  const isCurrent = (controller: AbortController) => !controller.signal.aborted
    && latest.current.editor === editor && latest.current.projectId === projectId
    && projectSettingsOpenAtom.get()

  useEffect(() => {
    nativePicker.current?.abort(); nativePicker.current = null
    setTitle(editor.getDocumentSettings().name); setConfirmation(null); setError(''); setChoosingDirectory(false)
    busy.current = false; setSaving(false)
  }, [editor, projectId])

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    setLoading(true); setLoadError(''); setWorkspace(null); setName(''); setPath('')
    void client.read(projectId, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
      .then(state => {
        if (!isCurrent(controller)) return
        setWorkspace(state.workspace)
        // A suggested/default directory is not a user-selected workspace.
        if (state.workspace.chosen) { setName(state.workspace.name ?? ''); setPath(state.workspace.path) }
      })
      .catch(cause => {
        if (!isCurrent(controller)) return
        const message = messageOf(cause)
        setLoadError(message); latest.current.onError(message)
      })
      .finally(() => { if (isCurrent(controller)) setLoading(false) })
    return () => { controller.abort(); nativePicker.current?.abort() }
  }, [editor, projectId, readAttempt])

  const close = () => {
    lifetime.current?.abort(); nativePicker.current?.abort(); nativePicker.current = null
    projectSettingsOpenAtom.set(false)
  }
  const changed = (field: 'title' | 'name' | 'path', value: string) => {
    setError(''); setConfirmation(null)
    if (field === 'title') setTitle(value)
    else if (field === 'name') setName(value)
    else setPath(value)
  }
  const chooseDirectory = async () => {
    const owner = lifetime.current
    if (!owner || !isCurrent(owner) || nativePicker.current || busy.current || loading || !workspace) return
    const controller = new AbortController()
    nativePicker.current = controller; setChoosingDirectory(true); setError('')
    try {
      const result = await nativeDirectoryPicker(projectId, path, AbortSignal.any([owner.signal, controller.signal, AbortSignal.timeout(150000)]))
      if (controller.signal.aborted || nativePicker.current !== controller || !isCurrent(owner) || !result.selected) return
      changed('path', result.path)
      if (!name.trim()) setName(result.path.split(/[\\/]/).filter(Boolean).at(-1) || '工作区')
    } catch (cause) {
      if (controller.signal.aborted || !isCurrent(owner)) return
      const message = messageOf(cause)
      setError(message); latest.current.onError(message)
    } finally {
      if (nativePicker.current === controller) {
        nativePicker.current = null
        if (isCurrent(owner)) setChoosingDirectory(false)
      }
    }
  }
  const save = async (confirmed = false) => {
    const controller = lifetime.current
    if (!controller || !isCurrent(controller) || busy.current || loading || choosingDirectory || (confirmed && !confirmation)) return
    const choice: WorkspaceChoice = confirmed && confirmation
      ? { ...confirmation, create: true }
      : { project: projectId, name, path, create: false }
    if (choice.project !== projectId) return
    const hasWorkspace = !!workspace?.chosen || !!name.trim() || !!path.trim()
    busy.current = true; setSaving(true); setError('')
    try {
      if (hasWorkspace) {
        const result = await client.save(choice, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
        if (!isCurrent(controller)) return
        if (result.needs_confirmation) { setConfirmation({ ...choice, create: false }); return }
        if (!result.saved) throw new Error('工作区尚未保存，请检查名称和绝对路径后重试。')
        setConfirmation(null)
        setWorkspace({ name: result.name ?? choice.name.trim(), path: result.path ?? choice.path.trim(), exists: result.exists ?? true, chosen: true })
        window.dispatchEvent(new CustomEvent('cocanvas-workspace-changed', { detail: { project: projectId } }))
      }
      if (!isCurrent(controller)) return
      editor.updateDocumentSettings({ name: title })
      await saveNow()
      if (!isCurrent(controller)) return
      // Autosave records errors in its atom rather than rejecting saveNow().
      const status = saveStateAtom.get()
      if (status.state !== 'saved') throw new Error(status.error || '项目尚未保存，请稍后重试。')
      close()
    } catch (cause) {
      if (!isCurrent(controller)) return
      const message = messageOf(cause)
      setError(message); latest.current.onError(message)
    } finally {
      if (isCurrent(controller)) { busy.current = false; setSaving(false) }
    }
  }

  const submit = (event: FormEvent) => { event.preventDefault(); if (!confirmation) void save() }

  return (
    <Modal title="项目与工作区" className="ca-rename ca-project-settings" onClose={close}>
      <form className="ca-rename__body" role="dialog" aria-modal="true" aria-label="项目与工作区" onSubmit={submit} onKeyDown={event => event.stopPropagation()} noValidate>
        <section className="ca-project-settings__section" aria-label="项目">
          <label className="ca-rename__field">
            <span>项目名称</span>
            <input autoFocus className="ca-panel__input" name="project-name" value={title} placeholder="未命名项目" disabled={saving} onChange={event => changed('title', event.target.value)} aria-describedby="project-settings-title-hint" />
          </label>
          <p className="ca-project-settings__hint" id="project-settings-title-hint">画布与项目列表显示的名称，与工作区名称分别保存。</p>
        </section>
        <section className="ca-project-settings__section" aria-label="工作区" aria-busy={loading}>
          <div className="ca-project-settings__heading"><strong>工作区</strong><span>{loading ? '正在读取…' : loadError ? '读取失败' : workspace?.chosen ? '已绑定当前项目' : '尚未选择'}</span></div>
          <label className="ca-rename__field">
            <span>工作区名称</span>
            <input className="ca-panel__input" name="workspace-name" value={name} placeholder="例如：角色短片素材" maxLength={120} disabled={loading || saving || !workspace} onChange={event => changed('name', event.target.value)} />
          </label>
          <div className="ca-rename__field">
            <label htmlFor="project-settings-workspace-path">工作区绝对路径</label>
            <div className="ca-project-settings__path-row"><input id="project-settings-workspace-path" className="ca-panel__input" name="workspace-path" value={path} placeholder="E:/Projects/MyFilm" spellCheck={false} disabled={loading || saving || !workspace || choosingDirectory} onChange={event => changed('path', event.target.value)} aria-describedby="project-settings-workspace-hint" /><button type="button" className="ca-panel__secondary" disabled={loading || saving || !workspace || choosingDirectory} onClick={() => void chooseDirectory()}>{choosingDirectory ? '选择中…' : '选择目录'}</button></div>
          </div>
          {choosingDirectory && <p className="ca-project-settings__hint" role="status">已打开 Windows 文件夹窗口，可在系统窗口中选择、新建目录或重命名。取消选择会保留当前草稿；系统窗口内的新建、重命名按 Windows 原生行为生效。</p>}
          <p className="ca-project-settings__hint" id="project-settings-workspace-hint">“选择目录”打开 Windows 原生窗口，支持系统新建文件夹、重命名和右键菜单。也可直接输入绝对路径；目录不存在时，保存后会先请你确认创建。{!workspace?.chosen && '首次设置时，两项留空即可仅保存项目名称。'}</p>
          <p className="ca-project-settings__hint">工作区仅用于此项目的新对话；已有会话继续使用原先绑定的目录。</p>
          {loadError && <div className="ca-project-settings__error" role="alert"><p>{loadError}</p><p>仍可仅保存项目名称，已有工作区绑定保持原样。</p><button type="button" className="ca-panel__secondary" disabled={loading || saving} onClick={() => setReadAttempt(value => value + 1)}>重新读取工作区</button></div>}
        </section>
        {confirmation && <div className="ca-project-settings__confirmation" role="alert">
          <strong>目录尚不存在，确认创建？</strong>
          <code>{confirmation.path.trim()}</code>
          <p>只有点击“创建目录并保存”才会创建此目录并将它绑定到当前项目。</p>
          <button type="button" className="ca-panel__secondary" disabled={saving} onClick={() => setConfirmation(null)}>取消创建</button>
        </div>}
        {error && <p className="ca-project-settings__error" role="alert">{error}</p>}
        <div className="ca-panel__foot">
          <button type="button" className="ca-panel__secondary" onClick={close}>取消</button>
          {confirmation
            ? <button type="button" className="ca-panel__primary" disabled={saving || choosingDirectory} onClick={() => void save(true)}>{saving ? '正在保存…' : '创建目录并保存'}</button>
            : <button type="submit" className="ca-panel__primary" disabled={loading || saving || choosingDirectory}>{saving ? '正在保存…' : '保存更改'}</button>}
        </div>
      </form>
    </Modal>
  )
}
