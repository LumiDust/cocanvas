import { useEffect, useRef, useState } from 'react'
import { atom, useValue, type Editor, type TLShapeId } from 'tldraw'

import { busy, currentChat, dshConnectionIssue, dshSessionAtom, DSH_PROVIDER, ensureDshProjectChat, getBotProjectId, sendMessage } from './bot'
import { refKind } from './comfy'
import { getWorkflowSelection, loadWorkflowCatalog } from './customWorkflows'
import type { CustomAction } from './customMarkers'
import { createBrowserWorkflowDraftRepository, type WorkflowDraft, type WorkflowDraftRepository } from './workflowDrafts'
import { isVideo, modelOf } from './models'
import type { GeneratorShape } from './shapes/GeneratorShape'
import { chatViewAtom } from './ui/AgentPanel'

export type GeneratorEditor = Pick<Editor, 'getShape' | 'updateShape' | 'markHistoryStoppingPoint'> & Partial<Pick<Editor, 'getSelectedShapeIds'>>
export const assistantReviewAtom = atom('workbench assistant review revision', 0)
const changed = () => assistantReviewAtom.set(assistantReviewAtom.get() + 1)
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []

function projectId() {
  const active = getBotProjectId()
  const url = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('project')
  if (!active || (url && url !== active)) throw new Error('当前项目已变化，请重新打开生成卡。')
  return active
}

function card(editor: GeneratorEditor, id: string): GeneratorShape {
  const shape = editor.getShape(id as TLShapeId)
  if (!shape || shape.type !== 'generator') throw new Error('目标生成卡已移除，请重新选择生成卡。')
  return shape as GeneratorShape
}

export function getGeneratorContext(editor: GeneratorEditor, id: string) {
  const project = projectId()
  const shape = card(editor, id)
  const model = modelOf(shape.props.workflow)
  const selected = getWorkflowSelection(shape.props.workflow)
  const feature = selected?.feature ?? model?.feature
  const mode = feature === 'refVideo' ? 'refs' : feature === 'motion' ? 'motion' : feature === 'lipsync' ? 'lipsync' : feature === 'video' ? 'frames' : isVideo(shape.props.workflow) ? String(shape.meta.videoMode ?? 'frames') : 'image'
  const refs = [
    ...strings(shape.meta.refs).map(src => ({ src, kind: refKind(src), role: 'reference' })),
    ...(['base', 'lastFrame', 'motion', 'speech'] as const).flatMap(role => typeof shape.meta[role] === 'string' && shape.meta[role] ? [{ src: shape.meta[role] as string, kind: refKind(shape.meta[role] as string), role }] : []),
  ]
  return {
    id: shape.id, project_id: project, prompt: shape.props.prompt, mode,
    workflow: { id: shape.props.workflow, label: model?.label ?? shape.props.workflow, feature: feature ?? null, file: selected?.file ?? model?.file ?? null, sizeMode: model?.sizeMode ?? 'editable' },
    refs, props: { ...shape.props },
    inputs: { refs: strings(shape.meta.refs), base: shape.meta.base ?? null, lastFrame: shape.meta.lastFrame ?? null, motion: shape.meta.motion ?? null, speech: shape.meta.speech ?? null, scenes: shape.meta.scenes ?? null, videoMode: shape.meta.videoMode ?? null },
  }
}

/** One atomic card update: file identity and input mode move together. */
export function modelSelectionPatch(workflow: string): { props: Partial<GeneratorShape['props']>; meta: { videoMode: string | null; scenes: null } } {
  const model = modelOf(workflow)
  const feature = getWorkflowSelection(workflow)?.feature ?? model?.feature
  const videoMode = feature === 'refVideo' ? 'refs' : feature === 'motion' ? 'motion' : feature === 'lipsync' ? 'lipsync' : feature === 'video' ? 'frames' : null
  const size = model?.sizeMode !== 'fixed' ? model?.defaultSize : undefined
  const props: Partial<GeneratorShape['props']> = { workflow }
  if (size) Object.assign(props, { resolution: 'custom', cw: size.width, ch: size.height, ratio: size.width + ':' + size.height })
  return { props, meta: { videoMode, scenes: null } }
}

const repositories = new WeakMap<GeneratorEditor, Promise<WorkflowDraftRepository>>()
function repository(editor: GeneratorEditor) {
  let result = repositories.get(editor)
  if (!result) {
    result = createBrowserWorkflowDraftRepository({ validateScope: scope => {
      try { return projectId() === scope.projectId && card(editor, scope.targetId).type === 'generator' } catch { return false }
    } })
    repositories.set(editor, result)
    void result.catch(() => repositories.delete(editor))
  }
  return result
}

function showWorkflowDraft(editor: GeneratorEditor, draft: WorkflowDraft) {
  if (draft.projectId !== projectId()) throw new Error('工作流提案属于其他项目。')
  const shape = card(editor, draft.targetId)
  editor.updateShape<GeneratorShape>({ id: shape.id, type: shape.type, meta: { ...shape.meta, workbenchWorkflowDraftId: draft.id } })
  changed()
  return draft
}

function workflowSourceStillMatches(editor: GeneratorEditor, draft: WorkflowDraft) {
  if (draft.projectId !== projectId()) return false
  const selected = getWorkflowSelection(card(editor, draft.targetId).props.workflow)
  return selected?.feature === draft.feature && selected.file === draft.file
}

export interface WorkflowDraftCommandArgs {
  action?: string
  target_id?: string
  project_id?: string
  feature?: string
  file?: string
  draft_id?: string
  workflow?: unknown
  edits?: Array<{ node?: string | number; input?: string; value?: unknown }>
  name?: string
  source_hash?: string
}

/** MCP exposes read/propose/review only. Saving and binding has a separate user action. */
export async function handleWorkflowDraftCommand(editor: GeneratorEditor, args: WorkflowDraftCommandArgs) {
  const project = projectId()
  if (args.project_id && args.project_id !== project) throw new Error('工作流提案项目已变化。')
  const repo = await repository(editor)
  if (args.action === 'list_drafts') {
    const drafts = await repo.listWorkflowDrafts(project)
    changed()
    return drafts.filter(d => (!args.target_id || d.targetId === args.target_id) && editor.getShape(d.targetId as TLShapeId)?.type === 'generator')
  }
  if (args.action === 'read_draft') {
    if (!args.draft_id) throw new Error('请提供 draft_id。')
    const draft = await repo.readWorkflowDraft(args.draft_id, project)
    if (args.target_id && draft.targetId !== args.target_id) throw new Error('工作流提案目标生成卡不匹配。')
    return showWorkflowDraft(editor, draft)
  }
  const target = args.target_id ? getGeneratorContext(editor, args.target_id) : null
  const feature = args.feature ?? target?.workflow.feature
  const file = args.file ?? target?.workflow.file
  if (!feature || !file) throw new Error('请提供当前生成卡绑定的 feature、file 和 target_id。')
  if (target && (target.workflow.feature !== feature || target.workflow.file !== file)) throw new Error('目标卡工作流已变化，请读取后重新提案。')
  if (args.action === 'read') {
    const source = await repo.readWorkflowSource({ feature: feature as CustomAction, file })
    changed()
    return source
  }
  if (args.action !== 'propose') throw new Error('支持 read、propose、read_draft、list_drafts；另存并使用由用户在页面操作。')
  if (!target || !args.target_id) throw new Error('工作流提案需要目标生成卡 target_id。')
  let workflow = args.workflow
  if (!workflow && args.edits?.length) {
    // Apply edits onto the source graph so untouched inputs and links survive verbatim.
    const source = await repo.readWorkflowSource({ feature: feature as CustomAction, file })
    const clone = JSON.parse(JSON.stringify(source.workflow)) as Record<string, { inputs?: Record<string, unknown> }>
    for (const edit of args.edits) {
      const node = clone[String(edit.node ?? '')]
      if (!node) throw new Error('工作流中没有节点 ' + String(edit.node) + '。')
      if (typeof edit.input !== 'string' || !edit.input) throw new Error('每条修改都需要 input 名称。')
      node.inputs = { ...(node.inputs ?? {}), [edit.input]: edit.value }
    }
    workflow = clone
  }
  if (!workflow) throw new Error('请提供 edits（推荐）或完整 workflow。')
  const draft = await repo.proposeWorkflowDraft({ feature: feature as CustomAction, file, targetId: args.target_id, projectId: project, workflow, name: args.name ?? '工作流提案', sourceHash: args.source_hash })
  if (!workflowSourceStillMatches(editor, draft)) throw new Error('目标卡工作流已变化，提案已保留；请重新读取当前卡。')
  return showWorkflowDraft(editor, draft)
}

export async function applyGeneratorWorkflowDraft(editor: GeneratorEditor, id: string, draftId: string, confirmation: { confirmed: true }) {
  if (!confirmation?.confirmed) throw new Error('请在页面点击“另存并使用”确认提案。')
  const project = projectId()
  const repo = await repository(editor)
  const draft = await repo.readWorkflowDraft(draftId, project)
  if (draft.targetId !== id || draft.status !== 'pending' || !workflowSourceStillMatches(editor, draft)) throw new Error('生成卡或工作流已变化，请重新提案。')
  if (!draft.review.valid) throw new Error('请先修正工作流审阅中的错误，再另存并使用。')
  const selected = () => !editor.getSelectedShapeIds || editor.getSelectedShapeIds().includes(id as TLShapeId)
  if (!selected()) throw new Error('目标生成卡已变化，请重新选择后确认。')
  const sourceWorkflow = card(editor, id).props.workflow
  const binding = await repo.applyWorkflowDraft(draftId, project, { confirmed: true })
  await loadWorkflowCatalog()
  const shape = card(editor, id)
  if (projectId() !== project || shape.props.workflow !== sourceWorkflow || !selected()) throw new Error('提案已另存，但生成卡已变化；未切换工作流。')
  editor.markHistoryStoppingPoint('use reviewed workflow')
  editor.updateShape<GeneratorShape>({ id: shape.id, type: shape.type, props: { workflow: binding.modelId }, meta: { ...shape.meta, workbenchWorkflowDraftId: null } })
  changed()
  return binding
}

export type GeneratorAssistantTask = 'optimize' | 'workflow'

/** All shortcuts use the regular project chat transport, with an explicit pinned chat. */
export async function sendGeneratorAssistantTask(editor: GeneratorEditor, id: string, task: GeneratorAssistantTask, instruction = '') {
  const context = getGeneratorContext(editor, id)
  if (task === 'optimize' && !context.prompt.trim()) throw new Error('请先填写生成描述，再使用 AI 优化。')
  if (task === 'workflow' && !context.workflow.file) throw new Error('请先选择本机已保存的工作流，再提出修改。')
  chatViewAtom.set('open')
  const chat = await ensureDshProjectChat(context.project_id)
  if (JSON.stringify(getGeneratorContext(editor, id)) !== JSON.stringify(context)) throw new Error('生成卡已变化，请重新发起任务。')
  const rules = '仅给提案，不生成、不直接覆盖文件；不提交生成任务、不更换全局工作流、不直接改卡描述。提案交给当前页面供用户确认，生成按钮始终是用户单独执行的动作。'
  const taskText = task === 'optimize'
    ? '请优化当前生成卡的完整描述，保留用户意图及参考素材对应关系。先用 DSH 原生 skill 工具读取 h3-prompt-writing（H3 视频）或适配当前模型的 Skill；不要使用 ComfyArt 的扁平 Skill 列表代替完整技能。先调用 generator(action=read,id)，再调用 generator(action=propose_prompt,id,prompt,source_prompt,source_workflow,note) 返回草稿。source_prompt 和 source_workflow 必须取本次读取的原值。'
    : '请修改当前生成卡绑定的工作流：' + instruction + '。使用 custom_workflow(action=read,feature,file,target_id) 读取源图；用 action=propose、target_id、feature、file、name、workflow、source_hash 返回审阅草稿，不调用任何 apply。'
  await sendMessage({
    text: taskText + '\n' + rules + '\n参考素材是画布上下文元数据，并非已查看的二进制附件；需查看时使用项目 MCP view_canvas / view_video。\n目标生成卡：' + id,
    context: JSON.stringify(context),
    // References already live in context; native DSH has no binary attachment receipts.
    refs: [],
    docs: [], kits: [],
  }, { chatId: chat.id, projectId: context.project_id, provider: DSH_PROVIDER })
  return { chatId: chat.id, projectId: context.project_id, id }
}

export interface GeneratorPromptDraft {
  version: 1
  id: string
  project_id: string
  prompt: string
  source_prompt: string
  source_workflow: string
  note: string
  created_at: string
  status: 'pending' | 'adopted' | 'discarded'
}
export interface ProposeGeneratorPromptArgs { id: string; prompt: string; source_prompt: string; source_workflow?: string; note?: string }

export function getGeneratorPromptDraft(editor: GeneratorEditor, id: string): GeneratorPromptDraft | null {
  const draft = card(editor, id).meta.workbenchPromptDraft
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return null
  const value = draft as unknown as GeneratorPromptDraft
  return value.version === 1 && typeof value.id === 'string' && typeof value.project_id === 'string' && typeof value.prompt === 'string' && typeof value.source_prompt === 'string' && typeof value.source_workflow === 'string' && typeof value.note === 'string' && ['pending', 'adopted', 'discarded'].includes(value.status) ? value : null
}

export function isGeneratorPromptDraftStale(editor: GeneratorEditor, id: string, draft = getGeneratorPromptDraft(editor, id)): boolean {
  if (!draft) return true
  const shape = card(editor, id)
  return draft.id !== id || draft.project_id !== projectId() || draft.source_prompt !== shape.props.prompt || draft.source_workflow !== shape.props.workflow
}

/** MCP creates a proposal in autosaved shape metadata, never an immediate prompt edit. */
export function proposeGeneratorPrompt(editor: GeneratorEditor, args: ProposeGeneratorPromptArgs) {
  const context = getGeneratorContext(editor, args.id)
  if (typeof args.prompt !== 'string' || !args.prompt.trim()) throw new Error('优化后的描述为空，请重新生成提案。')
  if (args.source_prompt !== context.prompt || (args.source_workflow !== undefined && args.source_workflow !== context.workflow.id)) throw new Error('描述或模型已变化，请重新优化。')
  const draft: GeneratorPromptDraft = { version: 1, id: args.id, project_id: context.project_id, prompt: args.prompt, source_prompt: args.source_prompt, source_workflow: context.workflow.id, note: typeof args.note === 'string' ? args.note : '', created_at: new Date().toISOString(), status: 'pending' }
  const shape = card(editor, args.id)
  editor.updateShape<GeneratorShape>({ id: shape.id, type: shape.type, meta: { ...shape.meta, workbenchPromptDraft: { ...draft } } })
  changed()
  return { id: shape.id, status: 'proposed', draft, message: '描述提案已就地显示，等待用户采用；尚未生成。' }
}

export function applyGeneratorPromptDraft(editor: GeneratorEditor, id: string) {
  const draft = getGeneratorPromptDraft(editor, id)
  if (!draft || draft.status !== 'pending') throw new Error('暂无待采用的描述提案。')
  if (isGeneratorPromptDraftStale(editor, id, draft)) throw new Error('描述或模型已变化，请重新优化。')
  const shape = card(editor, id)
  editor.markHistoryStoppingPoint('adopt generator description')
  editor.updateShape<GeneratorShape>({ id: shape.id, type: shape.type, props: { prompt: draft.prompt }, meta: { ...shape.meta, workbenchPromptDraft: { ...draft, status: 'adopted' } } })
  changed()
  return { id, status: 'adopted', prompt: draft.prompt }
}

export function discardGeneratorPromptDraft(editor: GeneratorEditor, id: string) {
  const shape = card(editor, id)
  const draft = getGeneratorPromptDraft(editor, id)
  if (!draft) return
  editor.updateShape<GeneratorShape>({ id: shape.id, type: shape.type, meta: { ...shape.meta, workbenchPromptDraft: { ...draft, status: 'discarded' } } })
  changed()
}

const displayValue = (value: unknown) => value === undefined ? '—' : typeof value === 'string' ? value : JSON.stringify(value)

/** Mount beside the generator description. The existing Generate button stays separate. */
export function GeneratorAssistantActions({ editor, id, onError }: { editor: Editor; id: string; onError?: (message: string) => void }) {
  const shape = useValue('workbench generator review', () => editor.getShape(id as TLShapeId) as GeneratorShape | undefined, [editor, id])
  const revision = useValue(assistantReviewAtom)
  const session = useValue(dshSessionAtom)
  const connectionIssue = useValue('workbench assistant connection', dshConnectionIssue, [])
  const assistantBusy = useValue('workbench assistant busy', () => currentChat()?.provider === DSH_PROVIDER && busy(), [])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [editingWorkflow, setEditingWorkflow] = useState(false)
  const [instruction, setInstruction] = useState('')
  const [workflowDraft, setWorkflowDraft] = useState<WorkflowDraft | null>(null)
  const currentProject = getBotProjectId()
  const savedDraftId = shape?.meta.workbenchWorkflowDraftId

  const activeTarget = useRef('')
  activeTarget.current = currentProject + ':' + id
  useEffect(() => {
    activeTarget.current = currentProject + ':' + id
    setError(''); setStatus(''); setEditingWorkflow(false); setInstruction(''); setWorkflowDraft(null); setPending(false)
    return () => { activeTarget.current = '' }
  }, [id, currentProject])

  useEffect(() => {
    let active = true
    void (async () => {
      const repo = await repository(editor)
      const drafts = typeof savedDraftId === 'string'
        ? [await repo.readWorkflowDraft(savedDraftId, currentProject)]
        : await repo.listWorkflowDrafts(currentProject)
      if (active) setWorkflowDraft(drafts.filter(d => d.targetId === id && d.projectId === currentProject && d.status === 'pending').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null)
    })().catch((e: unknown) => { if (active) setError(e instanceof Error ? e.message : String(e)) })
    return () => { active = false }
  }, [editor, id, currentProject, savedDraftId, revision])

  if (!shape || shape.type !== 'generator') return null
  const promptDraft = getGeneratorPromptDraft(editor, id)
  const proposal = promptDraft?.status === 'pending' ? promptDraft : null
  let stalePrompt = true
  let staleWorkflow = true
  try {
    stalePrompt = proposal ? isGeneratorPromptDraftStale(editor, id, proposal) : false
    staleWorkflow = workflowDraft ? !workflowSourceStillMatches(editor, workflowDraft) : false
  } catch { /* A project transition keeps proposals read-only until its new editor is ready. */ }
  const act = async (action: () => unknown | Promise<unknown>, done = '') => {
    const target = activeTarget.current
    setError(''); setStatus(''); setPending(true)
    try { await action(); if (done && activeTarget.current === target) setStatus(done) }
    catch (e) { const message = e instanceof Error ? e.message : String(e); if (activeTarget.current === target) { setError(message); onError?.(message) } }
    finally { if (activeTarget.current === target) setPending(false) }
  }
  const sendTask = (task: GeneratorAssistantTask) => act(async () => {
    const target = activeTarget.current
    await sendGeneratorAssistantTask(editor, id, task, instruction)
    if (activeTarget.current === target) setEditingWorkflow(false)
  }, '已发送到同一 DSH 项目助手，提案将在这里显示。')
  const openAssistant = () => act(async () => { await ensureDshProjectChat(currentProject); chatViewAtom.set('open') })

  return <section className="ca-workbench" aria-label="生成卡 AI 助手" onKeyDown={e => e.stopPropagation()}>
    <div className="ca-workbench__tools">
      <button type="button" className="ca-workbench__action ca-workbench__action--ai" disabled={pending || assistantBusy} onClick={() => void sendTask('optimize')}>AI 优化</button>
      <button type="button" className="ca-workbench__action" disabled={pending} aria-expanded={editingWorkflow} onClick={() => setEditingWorkflow(!editingWorkflow)}>改工作流</button>
      <button type="button" className="ca-workbench__assistant" onClick={() => void openAssistant()}>{session?.newSession && session.projectId === currentProject ? 'DSH 项目助手（新会话）' : 'DSH 项目助手'}</button>
    </div>
    {editingWorkflow && <form className="ca-workbench__request" onSubmit={e => { e.preventDefault(); if (instruction.trim()) void sendTask('workflow') }}>
      <input aria-label="工作流修改要求" value={instruction} placeholder="例如：采样步数改为 20，保留参考图和音轨" onChange={e => setInstruction(e.target.value)} autoFocus />
      <button type="submit" className="ca-workbench__action" disabled={pending || assistantBusy || !instruction.trim()}>请求提案</button>
    </form>}
    {connectionIssue && <p className="ca-workbench__hint" role="status">{connectionIssue}</p>}
    {(pending || status) && <p className="ca-workbench__hint" role="status">{pending ? '正在提交到项目助手…' : status}</p>}
    {error && <p className="ca-workbench__error" role="alert">{error}</p>}
    {proposal && <div className="ca-workbench__review" aria-label="描述提案预览">
      <div className="ca-workbench__review-head"><strong>描述提案</strong><span>采用后仍需单独点击生成</span></div>
      {proposal.note && <p className="ca-workbench__hint">{proposal.note}</p>}
      <div className="ca-workbench__comparison">
        <div><span className="ca-workbench__caption">原描述</span><p>{proposal.source_prompt}</p></div>
        <div><span className="ca-workbench__caption">新描述</span><p>{proposal.prompt}</p></div>
      </div>
      {stalePrompt && <p className="ca-workbench__error">描述或模型已变化，请重新优化。</p>}
      <div className="ca-workbench__tools">
        <button type="button" className="ca-workbench__action" disabled={pending || stalePrompt} onClick={() => void act(() => applyGeneratorPromptDraft(editor, id), '已采用描述，可用 Ctrl+Z 撤销；尚未生成。')}>采用描述</button>
        <button type="button" className="ca-workbench__action" disabled={pending} onClick={() => discardGeneratorPromptDraft(editor, id)}>放弃提案</button>
        {stalePrompt && <button type="button" className="ca-workbench__action" disabled={pending || assistantBusy} onClick={() => void sendTask('optimize')}>重新优化</button>}
      </div>
    </div>}
    {workflowDraft && <div className="ca-workbench__review" aria-label="工作流提案预览">
      <div className="ca-workbench__review-head"><strong>工作流提案</strong><span>{workflowDraft.name}</span></div>
      <p className="ca-workbench__hint">源文件：{workflowDraft.file}。确认后另存新文件，仅用于这张生成卡。</p>
      <div className="ca-workbench__workflow-diff">
        <table><thead><tr><th>节点 / 输入</th><th>原值</th><th>新值</th></tr></thead><tbody>
          {workflowDraft.review.changes.map((change, index) => <tr key={index}><th>{change.nodeId}{change.input ? '.' + change.input : ''}<small>{change.kind}</small></th><td>{displayValue(change.before)}</td><td>{displayValue(change.after)}</td></tr>)}
        </tbody></table>
        {!workflowDraft.review.changes.length && <p>工作流内容未变化。</p>}
      </div>
      {workflowDraft.review.errors.map((issue, index) => <p className="ca-workbench__error" key={index}>{issue.nodeId ? issue.nodeId + ': ' : ''}{issue.message}</p>)}
      {workflowDraft.review.warnings.map((issue, index) => <p className="ca-workbench__hint" key={index}>{issue.message}</p>)}
      {staleWorkflow && <p className="ca-workbench__error">目标卡工作流已变化，请重新提案。</p>}
      <div className="ca-workbench__tools">
        <button type="button" className="ca-workbench__action" disabled={pending || staleWorkflow || !workflowDraft.review.valid} onClick={() => void act(() => applyGeneratorWorkflowDraft(editor, id, workflowDraft.id, { confirmed: true }), '已另存并用于这张生成卡；尚未生成。')}>另存并使用</button>
        <button type="button" className="ca-workbench__action" disabled={pending} onClick={() => void act(async () => { await (await repository(editor)).discardWorkflowDraft(workflowDraft.id, currentProject); changed() })}>放弃提案</button>
      </div>
    </div>}
  </section>
}

