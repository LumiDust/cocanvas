import type { PromptGraph } from './comfy'
import type { Check, CustomAction } from './customMarkers'

const WORKFLOWS = 'comfyart/workflows'
const DRAFTS = 'comfyart/workflow-drafts'
const FEATURES: readonly CustomAction[] = ['generate', 'edit', 'style', 'inpaint', 'expand', 'upscale', 'cutout', 'erase', 'angles', 'layers', 'video', 'animate', 'creativeUpscale', 'refVideo', 'motion', 'lipsync', 'extend', 'videoUpscale', 'videoCutout', 'model3d', 'views', 'music', 'speech', 'clone', 'sfx']
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key)

export interface WorkflowDraftStorage {
  listUserFiles(dir: string): Promise<string[]>
  readUserJson<T>(path: string, fallback: T): Promise<T>
  writeUserJson(path: string, data: unknown): Promise<void>
  writeUserText(path: string, body: string): Promise<void>
  /** Create-only protocol: false means a competing file exists; atomicity depends on the adapter/backend. */
  createUserText?(path: string, body: string): Promise<boolean>
  withLock?<T>(key: string, work: () => Promise<T>): Promise<T>
}

export interface WorkflowNodeInfo {
  input?: { required?: Record<string, unknown>; optional?: Record<string, unknown> }
  output?: string[]
}
export type WorkflowNodeInventory = Record<string, WorkflowNodeInfo>
export interface WorkflowDraftScope { projectId: string; targetId: string }
export interface WorkflowDraftDependencies {
  storage: WorkflowDraftStorage
  checkWorkflow(graph: PromptGraph, feature: CustomAction): Check
  inventory(classes: string[]): Promise<WorkflowNodeInventory>
  validateScope(scope: WorkflowDraftScope): boolean | Promise<boolean>
  features?: readonly CustomAction[]
  newId?(): string
  now?(): Date
}
export interface WorkflowReviewIssue { code: string; message: string; nodeId?: string; input?: string }
export interface WorkflowChange {
  kind: 'node-added' | 'node-removed' | 'node-class-changed' | 'node-metadata-changed' | 'input-added' | 'input-removed' | 'input-changed' | 'graph-changed'
  nodeId: string
  input?: string
  before?: unknown
  after?: unknown
  text: string
}
export interface WorkflowDraftReview {
  valid: boolean
  errors: WorkflowReviewIssue[]
  warnings: WorkflowReviewIssue[]
  markers: Check['markers']
  changes: WorkflowChange[]
  summary: { nodesAdded: number; nodesRemoved: number; nodesChanged: number; inputsChanged: number }
  humanReadable: string
}
export interface WorkflowBinding { feature: CustomAction; file: string; modelId: string }
export interface WorkflowDraft extends WorkflowDraftScope {
  version: 1
  id: string
  status: 'pending' | 'applied' | 'discarded'
  feature: CustomAction
  file: string
  sourceHash: string
  workflowHash: string
  name: string
  workflow: unknown
  review: WorkflowDraftReview
  createdAt: string
  updatedAt: string
  result?: WorkflowBinding
  application?: { file: string }
}
export interface ProposeWorkflowDraftArgs extends WorkflowDraftScope { feature: CustomAction; file: string; workflow: unknown; name: string; sourceHash?: string }
export interface WorkflowSource { feature: CustomAction; file: string; modelId: string; workflow: PromptGraph; sourceHash: string }

export class WorkflowDraftError extends Error {
  readonly code: string
  readonly details: unknown
  constructor(code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'WorkflowDraftError'
    this.code = code
    this.details = details
  }
}

function basename(value: unknown, json = false): string {
  if (typeof value !== 'string' || !value || value !== value.trim() || value.length > 180 || /[\\/:%*?"<>|\x00-\x1f\x7f]/.test(value) || value === '.' || value === '..' || /[. ]$/.test(value) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value) || (json && !/\.json$/i.test(value))) {
    throw new WorkflowDraftError('invalid_file', 'Workflow files must be plain basenames ending in .json; names must stay in their feature directory.')
  }
  return value
}

function canonical(value: unknown, depth = 0): string {
  if (depth > 100) throw new WorkflowDraftError('invalid_json', 'Workflow JSON is nested too deeply.')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v, depth + 1)).join(',')}]`
  if (record(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return `{${Object.keys(value).sort().map((key) => {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new WorkflowDraftError('invalid_json', `Reserved JSON key: ${key}`)
      return `${JSON.stringify(key)}:${canonical(value[key], depth + 1)}`
    }).join(',')}}`
  }
  throw new WorkflowDraftError('invalid_json', 'Workflow must contain only finite JSON values.')
}

function copyJson<T>(value: T): T {
  const text = canonical(value)
  if (text.length > 5_000_000) throw new WorkflowDraftError('invalid_json', 'Workflow JSON exceeds the 5,000,000-character review limit.')
  return JSON.parse(text) as T
}

async function hash(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonical(value))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return `sha256:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')}`
}

function apiGraph(value: unknown): PromptGraph {
  if (!record(value) || own(value, 'nodes') || !Object.keys(value).length || Object.keys(value).length > 10_000) throw new WorkflowDraftError('invalid_graph', 'Expected a non-empty API graph keyed by node ID, not a UI workflow.')
  for (const [id, node] of Object.entries(value)) {
    if (!id || !record(node) || typeof node.class_type !== 'string' || !node.class_type.trim() || !record(node.inputs) || (node._meta !== undefined && (!record(node._meta) || (node._meta.title !== undefined && typeof node._meta.title !== 'string')))) throw new WorkflowDraftError('invalid_graph', `Node ${id} needs class_type, inputs, and an optional string _meta.title.`)
  }
  return value as PromptGraph
}

function identifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(value) || value === '.' || value === '..') throw new WorkflowDraftError('invalid_scope', `${label} must be a stable identifier.`)
  return value
}

function draftId(value: unknown): string {
  if (typeof value !== 'string' || !/^wd-[a-z0-9_-]{1,100}$/i.test(value)) throw new WorkflowDraftError('invalid_draft_id', 'Expected a workflow draft ID.')
  return value
}

function workflowName(value: unknown): string {
  const name = basename(value).replace(/(?:\.api)?\.json$/i, '')
  if (!name || name.length > 120) throw new WorkflowDraftError('invalid_file', 'Give the draft a non-empty workflow name of at most 120 characters.')
  basename(`${name}.json`, true)
  return name
}

const display = (value: unknown) => { const text = canonical(value); return text.length > 180 ? `${text.slice(0, 177)}...` : text }
const same = (a: unknown, b: unknown) => a === undefined || b === undefined ? a === b : canonical(a) === canonical(b)

function diff(source: PromptGraph, workflow: unknown): WorkflowChange[] {
  let graph: PromptGraph
  try { graph = apiGraph(workflow) } catch { return [{ kind: 'graph-changed', nodeId: '', before: source, after: workflow, text: 'Proposed data is not an API graph.' }] }
  const changes: WorkflowChange[] = []
  for (const nodeId of [...new Set([...Object.keys(source), ...Object.keys(graph)])].sort()) {
    const before = source[nodeId], after = graph[nodeId]
    if (!before || !after) {
      const kind = before ? 'node-removed' : 'node-added'
      changes.push({ kind, nodeId, ...(before ? { before } : { after }), text: `${before ? 'Remove' : 'Add'} node ${nodeId} (${(before ?? after).class_type}).` })
      continue
    }
    if (before.class_type !== after.class_type) changes.push({ kind: 'node-class-changed', nodeId, before: before.class_type, after: after.class_type, text: `Node ${nodeId}: class ${before.class_type} -> ${after.class_type}.` })
    const beforeMeta = Object.fromEntries(Object.entries(before).filter(([k]) => k !== 'inputs' && k !== 'class_type'))
    const afterMeta = Object.fromEntries(Object.entries(after).filter(([k]) => k !== 'inputs' && k !== 'class_type'))
    if (!same(beforeMeta, afterMeta)) changes.push({ kind: 'node-metadata-changed', nodeId, before: beforeMeta, after: afterMeta, text: `Node ${nodeId}: metadata ${display(beforeMeta)} -> ${display(afterMeta)}.` })
    for (const input of [...new Set([...Object.keys(before.inputs), ...Object.keys(after.inputs)])].sort()) {
      const a = before.inputs[input], b = after.inputs[input]
      if (same(a, b)) continue
      changes.push({ kind: !own(before.inputs, input) ? 'input-added' : !own(after.inputs, input) ? 'input-removed' : 'input-changed', nodeId, input, ...(a === undefined ? {} : { before: a }), ...(b === undefined ? {} : { after: b }), text: `Node ${nodeId}.${input}: ${a === undefined ? '(absent)' : display(a)} -> ${b === undefined ? '(absent)' : display(b)}.` })
    }
  }
  return changes
}

function validateGraph(graph: PromptGraph, inventory: WorkflowNodeInventory | null): WorkflowReviewIssue[] {
  const issues: WorkflowReviewIssue[] = []
  const dependencies = new Map(Object.keys(graph).map((id) => [id, new Set<string>()]))
  for (const [nodeId, node] of Object.entries(graph)) {
    const info = inventory && own(inventory, node.class_type) ? inventory[node.class_type] : undefined
    if (inventory && !record(info)) issues.push({ code: 'unknown_class', message: `Node ${nodeId}: class ${node.class_type} is not installed on the selected backend.`, nodeId })
    const required = record(info?.input?.required) ? info.input.required : {}
    const optional = record(info?.input?.optional) ? info.input.optional : {}
    const specs = { ...required, ...optional }
    // Dotted inputs (`images.image_1`, `values.a`) are dynamic collection slots the backend
    // enumerates for the UI, not obligations: a text-to-image graph legitimately omits them.
    // A required entry shaped as an object (not a [type, options] tuple) is a nested collection
    // such as `images`; graphs routinely omit it when the feature is unused.
    for (const input of Object.keys(required)) {
      const spec = required[input]
      const group = !Array.isArray(spec) && record(spec)
      // COMFY_AUTOGROW_V3 declares a growable list; with min 0 an empty/absent list is legal.
      const grow = Array.isArray(spec) && typeof spec[0] === 'string' && spec[0].startsWith('COMFY_AUTOGROW')
      const options = Array.isArray(spec) && record(spec[1]) ? spec[1] as Record<string, unknown> : undefined
      const optionalGrow = grow && (options?.min ?? 0) === 0
      if (!group && !optionalGrow && !own(node.inputs, input)) issues.push({ code: 'input_required', nodeId, input, message: `Node ${nodeId}.${input}: required input is missing.` })
    }
    for (const [input, value] of Object.entries(node.inputs)) {
      const spec = Array.isArray(specs[input]) ? specs[input] as unknown[] : []
      const expected = typeof spec[0] === 'string' ? spec[0] : undefined
      const at = { nodeId, input }
      if (Array.isArray(value)) {
        if (value.length !== 2 || typeof value[0] !== 'string' || !Number.isSafeInteger(value[1]) || (value[1] as number) < 0) { issues.push({ ...at, code: 'invalid_link', message: `Node ${nodeId}.${input}: links must be [nodeId, non-negative integer outputIndex].` }); continue }
        const [upstream, slot] = value as [string, number]
        if (!own(graph, upstream)) { issues.push({ ...at, code: 'link_missing_node', message: `Node ${nodeId}.${input}: upstream node ${upstream} does not exist.` }); continue }
        dependencies.get(nodeId)!.add(upstream)
        const output = inventory?.[graph[upstream].class_type]?.output
        if (Array.isArray(output)) {
          if (slot >= output.length) issues.push({ ...at, code: 'link_output_slot', message: `Node ${nodeId}.${input}: ${upstream} has no output slot ${slot}.` })
          else if (expected && expected !== '*' && output[slot] !== '*' && !expected.split(',').map((s) => s.trim()).includes(output[slot])) issues.push({ ...at, code: 'link_type_mismatch', message: `Node ${nodeId}.${input}: expected ${expected}, received ${output[slot]} from ${upstream}[${slot}].` })
        }
      } else {
        const valid = expected === 'STRING' ? typeof value === 'string' : expected === 'INT' ? Number.isSafeInteger(value) : expected === 'FLOAT' ? typeof value === 'number' && Number.isFinite(value) : expected === 'BOOLEAN' ? typeof value === 'boolean' : true
        if (!valid) issues.push({ ...at, code: 'input_type', message: `Node ${nodeId}.${input}: expected a literal ${expected} widget or a link.` })
        if (Array.isArray(spec[0]) && !spec[0].some((option) => same(option, value))) issues.push({ ...at, code: 'input_option', message: `Node ${nodeId}.${input}: value is absent from the installed node's option inventory.` })
      }
    }
  }
  const dependants = new Map(Object.keys(graph).map((id) => [id, new Set<string>()]))
  const remaining = new Map([...dependencies].map(([id, deps]) => [id, deps.size]))
  for (const [id, deps] of dependencies) for (const dep of deps) dependants.get(dep)!.add(id)
  const ready = [...remaining].filter(([, count]) => count === 0).map(([id]) => id)
  for (let i = 0; i < ready.length; i++) for (const id of dependants.get(ready[i])!) {
    remaining.set(id, remaining.get(id)! - 1)
    if (!remaining.get(id)) ready.push(id)
  }
  if (ready.length !== Object.keys(graph).length) issues.push({ code: 'graph_cycle', message: `API graph contains a cycle involving nodes ${[...remaining].filter(([, n]) => n > 0).map(([id]) => id).join(', ')}.` })
  return issues
}

function storedReview(value: unknown): boolean {
  if (!record(value) || typeof value.valid !== 'boolean' || typeof value.humanReadable !== 'string' || !record(value.markers) || !record(value.summary)) return false
  const issue = (v: unknown) => record(v) && typeof v.code === 'string' && typeof v.message === 'string' && (v.nodeId === undefined || typeof v.nodeId === 'string') && (v.input === undefined || typeof v.input === 'string')
  return Array.isArray(value.errors) && value.errors.every(issue) && Array.isArray(value.warnings) && value.warnings.every(issue) && Array.isArray(value.changes) && value.changes.every((c) => record(c) && typeof c.nodeId === 'string' && typeof c.text === 'string' && ['node-added', 'node-removed', 'node-class-changed', 'node-metadata-changed', 'input-added', 'input-removed', 'input-changed', 'graph-changed'].includes(String(c.kind)) && (c.input === undefined || typeof c.input === 'string')) && ['nodesAdded', 'nodesRemoved', 'nodesChanged', 'inputsChanged'].every((key) => Number.isSafeInteger((value.summary as Record<string, unknown>)[key]) && ((value.summary as Record<string, number>)[key] >= 0))
}

function strictMarkers(graph: PromptGraph): WorkflowReviewIssue[] {
  const issues: WorkflowReviewIssue[] = []
  const fields: Record<string, readonly string[]> = { prompt: ['text', 'prompt', 'value', 'string', 'tags', 'caption', 'style', 'target_text'], lyrics: ['lyrics', 'value', 'text', 'string'], width: ['value', 'width'], height: ['value', 'height'], count: ['value', 'batch_size', 'amount'], seconds: ['value', 'seconds', 'duration', 'max_duration'], strength: ['value', 'denoise', 'strength'] }
  for (const [nodeId, node] of Object.entries(graph)) {
    const tags = (node._meta?.title ?? '').toLowerCase().split(/[\s,]+/)
    for (const marker of ['prompt', 'lyrics', 'size', 'width', 'height', 'count', 'seconds', 'strength']) {
      if (!tags.includes(`@${marker}`)) continue
      const keys = marker === 'size' ? ['width', 'height'] : [fields[marker].find((key) => own(node.inputs, key))]
      for (const input of keys) {
        if (!input) { issues.push({ code: 'marker_unsafe_input', nodeId, message: `Node ${nodeId}: @${marker} requires a recognized literal widget; unrelated strings such as negative_prompt and ref_image_size are not fallback destinations.` }); continue }
        const value = node.inputs[input]
        if (Array.isArray(value)) issues.push({ code: 'marker_linked_input', nodeId, input, message: `Node ${nodeId}.${input}: @${marker} points to a linked input. Put the marker on its literal upstream widget instead.` })
        else if (typeof value !== (marker === 'prompt' || marker === 'lyrics' ? 'string' : 'number')) issues.push({ code: 'marker_widget_type', nodeId, input, message: `Node ${nodeId}.${input}: @${marker} needs a literal ${marker === 'prompt' || marker === 'lyrics' ? 'string' : 'number'} widget.` })
      }
    }
  }
  return issues
}

let mutationTail = Promise.resolve()
async function serialize<T>(work: () => Promise<T>): Promise<T> {
  const previous = mutationTail
  let release = () => {}
  mutationTail = new Promise<void>((resolve) => { release = resolve })
  await previous
  try { return await work() } finally { release() }
}

export function createWorkflowDraftRepository(deps: WorkflowDraftDependencies) {
  const mutate = <T>(work: () => Promise<T>) => serialize(() => deps.storage.withLock ? deps.storage.withLock('comfyart-workflow-drafts', work) : work())
  function featureOf(value: unknown): CustomAction {
    if (typeof value !== 'string' || !FEATURES.includes(value as CustomAction) || !(deps.features ?? FEATURES).includes(value as CustomAction)) throw new WorkflowDraftError('invalid_feature', 'feature must be a whitelisted CustomAction.')
    return value as CustomAction
  }

  async function readWorkflowSource(args: { feature: CustomAction; file: string }): Promise<WorkflowSource> {
    const feature = featureOf(args.feature)
    const file = basename(args.file, true)
    const data = await deps.storage.readUserJson<unknown>(`${WORKFLOWS}/${feature}/${file}`, null)
    if (data === null) throw new WorkflowDraftError('source_missing', `Saved workflow ${file} does not exist for ${feature}.`)
    const workflow = apiGraph(copyJson(data))
    return { feature, file, workflow, sourceHash: await hash(workflow), modelId: `custom:${feature}:${encodeURIComponent(file)}` }
  }

  const timestamp = () => (deps.now?.() ?? new Date()).toISOString()
  const draftPath = (id: string, projectId: string) => `${DRAFTS}/${encodeURIComponent(identifier(projectId, 'projectId'))}/${draftId(id)}.json`

  async function assertScope(scope: WorkflowDraftScope) {
    identifier(scope.projectId, 'projectId')
    if (typeof scope.targetId !== 'string' || !scope.targetId.trim() || scope.targetId.length > 200 || /[\x00-\x1f\x7f]/.test(scope.targetId) || !await deps.validateScope(scope)) throw new WorkflowDraftError('scope_mismatch', 'The target card must exist in the active project.')
  }

  async function review(source: PromptGraph, workflow: unknown, feature: CustomAction): Promise<WorkflowDraftReview> {
    const errors: WorkflowReviewIssue[] = [], warnings: WorkflowReviewIssue[] = []
    let markers: Check['markers'] = {}
    let graph: PromptGraph | undefined
    try { graph = apiGraph(workflow) } catch (e) { errors.push({ code: 'invalid_graph', message: e instanceof Error ? e.message : String(e) }) }
    if (graph) {
      errors.push(...strictMarkers(graph))
      try {
        const checked = deps.checkWorkflow(copyJson(graph), feature)
        markers = checked.markers
        errors.push(...checked.errors.map((message) => ({ code: 'marker_check', message })))
        warnings.push(...checked.warnings.map((message) => ({ code: 'marker_warning', message })))
      } catch (e) { errors.push({ code: 'marker_check_failed', message: e instanceof Error ? e.message : String(e) }) }
      let inventory: WorkflowNodeInventory | null = null
      try {
        const classes = [...new Set(Object.values(graph).map((n) => n.class_type))].sort()
        inventory = await deps.inventory(classes)
        if (!record(inventory)) throw new Error('Invalid object_info response')
      } catch (e) { inventory = null; errors.push({ code: 'inventory_unavailable', message: `Node inventory lookup failed: ${e instanceof Error ? e.message : String(e)}` }) }
      errors.push(...validateGraph(graph, inventory))
    }
    const changes = diff(source, workflow)
    const summary = { nodesAdded: changes.filter((c) => c.kind === 'node-added').length, nodesRemoved: changes.filter((c) => c.kind === 'node-removed').length, nodesChanged: new Set(changes.filter((c) => !['node-added', 'node-removed'].includes(c.kind)).map((c) => c.nodeId)).size, inputsChanged: changes.filter((c) => c.kind.startsWith('input-')).length }
    if (!changes.length) warnings.push({ code: 'no_changes', message: 'The proposal has no node or input changes.' })
    const humanReadable = [`${errors.length ? 'Validation failed' : 'Validation passed'}: ${summary.nodesAdded} nodes added, ${summary.nodesRemoved} removed, ${summary.nodesChanged} changed; ${summary.inputsChanged} input changes.`, ...changes.map((c) => c.text), ...errors.map((e) => `ERROR [${e.code}] ${e.message}`), ...warnings.map((w) => `WARNING [${w.code}] ${w.message}`)].join('\n')
    return { valid: !errors.length, errors, warnings, markers, changes, summary, humanReadable }
  }

  async function readWorkflowDraft(id: string, projectId: string): Promise<WorkflowDraft> {
    const data = await deps.storage.readUserJson<unknown>(draftPath(id, projectId), null)
    if (data === null) throw new WorkflowDraftError('draft_missing', 'Workflow draft was not found in this project.')
    if (!record(data) || data.version !== 1 || data.id !== id || data.projectId !== projectId || typeof data.status !== 'string' || !['pending', 'applied', 'discarded'].includes(data.status) || typeof data.file !== 'string' || typeof data.name !== 'string' || !own(data, 'workflow') || typeof data.sourceHash !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(data.sourceHash) || typeof data.workflowHash !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(data.workflowHash) || typeof data.createdAt !== 'string' || !Number.isFinite(Date.parse(data.createdAt)) || typeof data.updatedAt !== 'string' || !Number.isFinite(Date.parse(data.updatedAt)) || !storedReview(data.review) || (data.application !== undefined && !record(data.application)) || (data.status !== 'applied' && data.result !== undefined)) throw new WorkflowDraftError('draft_corrupt', 'Stored workflow draft has an invalid record.')
    let draft: WorkflowDraft
    try { draft = copyJson(data) as unknown as WorkflowDraft } catch (e) { throw new WorkflowDraftError('draft_corrupt', 'Stored workflow draft is not reviewable JSON.', e instanceof Error ? e.message : String(e)) }
    featureOf(draft.feature)
    basename(draft.file, true)
    workflowName(draft.name)
    await assertScope(draft)
    if (draft.application && (!record(draft.application) || typeof draft.application.file !== 'string' || basename(draft.application.file, true).toLowerCase() === draft.file.toLowerCase())) throw new WorkflowDraftError('draft_corrupt', 'Stored application must point to a new workflow basename.')
    if (draft.status === 'applied' && (!draft.result || draft.result.feature !== draft.feature || typeof draft.result.file !== 'string' || basename(draft.result.file, true).toLowerCase() === draft.file.toLowerCase() || draft.result.modelId !== `custom:${draft.feature}:${encodeURIComponent(draft.result.file)}`)) throw new WorkflowDraftError('draft_corrupt', 'Applied draft has an invalid workflow binding.')
    if (await hash(draft.workflow) !== draft.workflowHash) throw new WorkflowDraftError('draft_corrupt', 'Stored proposal graph differs from its recorded hash.')
    return draft
  }

  async function proposeUnlocked(args: ProposeWorkflowDraftArgs): Promise<WorkflowDraft> {
    await assertScope(args)
    const name = workflowName(args.name)
    const source = await readWorkflowSource(args)
    if (args.sourceHash !== undefined && source.sourceHash !== args.sourceHash) throw new WorkflowDraftError('source_changed', 'The source workflow changed after it was read. Read it again and propose against the current graph.', { expected: args.sourceHash, actual: source.sourceHash })
    const workflow = copyJson(args.workflow)
    const checked = await review(source.workflow, workflow, source.feature)
    await assertScope(args)
    const id = draftId(deps.newId?.() ?? `wd-${crypto.randomUUID()}`)
    const path = draftPath(id, args.projectId)
    if (await deps.storage.readUserJson<unknown>(path, undefined) !== undefined) throw new WorkflowDraftError('draft_exists', 'Generated draft ID already exists; retry with a fresh ID.')
    const now = timestamp()
    const draft: WorkflowDraft = { version: 1, id, status: 'pending', feature: source.feature, file: source.file, sourceHash: source.sourceHash, workflowHash: await hash(workflow), name, projectId: args.projectId, targetId: args.targetId, workflow, review: checked, createdAt: now, updatedAt: now }
    const persisted = copyJson(draft)
    await deps.storage.writeUserJson(path, persisted)
    return copyJson(persisted)
  }

  const proposeWorkflowDraft = (args: ProposeWorkflowDraftArgs) => mutate(() => proposeUnlocked(args))

  async function currentSource(draft: WorkflowDraft): Promise<WorkflowSource> {
    const source = await readWorkflowSource(draft)
    if (source.sourceHash !== draft.sourceHash) throw new WorkflowDraftError('source_changed', 'The source workflow changed while this draft was pending. Read it again and create a fresh proposal.', { expected: draft.sourceHash, actual: source.sourceHash })
    return source
  }

  async function freshFile(draft: WorkflowDraft): Promise<string> {
    const dir = `${WORKFLOWS}/${draft.feature}`
    const files = new Set((await deps.storage.listUserFiles(dir)).map((f) => f.toLowerCase()))
    files.add(draft.file.toLowerCase())
    for (let version = 1; version <= 10_000; version++) {
      const file = basename(`${draft.name}${version === 1 ? '' : `-v${version}`}.json`, true)
      if (!files.has(file.toLowerCase()) && await deps.storage.readUserJson<unknown>(`${dir}/${file}`, undefined) === undefined) return file
    }
    throw new WorkflowDraftError('name_exhausted', 'Every workflow version suffix is already occupied; choose a new draft name.')
  }

  async function applyWorkflowDraft(id: string, projectId: string, confirmation?: { confirmed: boolean }): Promise<WorkflowBinding> {
    if (confirmation?.confirmed !== true) throw new WorkflowDraftError('confirmation_required', 'Apply is a page confirmation action; confirmed: true is required.')
    return mutate(async () => {
      const draft = await readWorkflowDraft(id, projectId)
      if (draft.status === 'applied') {
        const saved = await deps.storage.readUserJson<unknown>(`${WORKFLOWS}/${draft.feature}/${draft.result!.file}`, undefined)
        if (saved === undefined || await hash(saved) !== draft.workflowHash) throw new WorkflowDraftError('copy_verification_failed', 'The previously applied copy was removed or edited; its binding was not reused.')
        return draft.result!
      }
      if (draft.status === 'discarded') throw new WorkflowDraftError('draft_discarded', 'This workflow proposal was discarded.')
      const source = await currentSource(draft)
      draft.review = await review(source.workflow, draft.workflow, draft.feature)
      if (!draft.review.valid) {
        draft.updatedAt = timestamp()
        await deps.storage.writeUserJson(draftPath(id, projectId), draft)
        throw new WorkflowDraftError('validation_failed', 'The proposed workflow failed review; no workflow file was created.', draft.review)
      }
      const graph = apiGraph(draft.workflow)
      let file = draft.application?.file
      // A persisted plan lets retries finish a successful copy whose status write failed.
      if (file) {
        const saved = await deps.storage.readUserJson<unknown>(`${WORKFLOWS}/${draft.feature}/${file}`, undefined)
        if (saved !== undefined && await hash(saved) !== draft.workflowHash) file = undefined
      }
      for (let attempt = 0; attempt < 100; attempt++) {
        const recovering = file !== undefined
        file ??= await freshFile(draft)
        draft.application = { file }
        draft.updatedAt = timestamp()
        await deps.storage.writeUserJson(draftPath(id, projectId), draft)
        await currentSource(draft)
        await assertScope(draft)
        const path = `${WORKFLOWS}/${draft.feature}/${file}`
        const saved = await deps.storage.readUserJson<unknown>(path, undefined)
        if (saved !== undefined) {
          if (!recovering || await hash(saved) !== draft.workflowHash) { file = undefined; continue }
        } else if (deps.storage.createUserText) {
          if (!await deps.storage.createUserText(path, JSON.stringify(graph, null, 2))) { file = undefined; continue }
        } else {
          // Legacy adapters rely on the mutation lock and immediate existence check.
          await deps.storage.writeUserText(path, JSON.stringify(graph, null, 2))
        }
        const written = await deps.storage.readUserJson<unknown>(path, undefined)
        if (written === undefined || await hash(written) !== draft.workflowHash) throw new WorkflowDraftError('copy_verification_failed', 'The saved workflow did not match the reviewed graph; the draft remains pending.')
        const result: WorkflowBinding = { feature: draft.feature, file, modelId: `custom:${draft.feature}:${encodeURIComponent(file)}` }
        draft.status = 'applied'
        draft.result = result
        draft.updatedAt = timestamp()
        await deps.storage.writeUserJson(draftPath(id, projectId), draft)
        return result
      }
      throw new WorkflowDraftError('name_contention', 'Workflow filenames kept changing during apply; the draft remains pending.')
    })
  }

  async function listWorkflowDrafts(projectId: string): Promise<WorkflowDraft[]> {
    const dir = `${DRAFTS}/${encodeURIComponent(identifier(projectId, 'projectId'))}`
    const files = (await deps.storage.listUserFiles(dir)).filter((f) => /^wd-[a-z0-9_-]{1,100}\.json$/i.test(f)).sort()
    const drafts = await Promise.all(files.map(async (file) => {
      try { return await readWorkflowDraft(file.slice(0, -5), projectId) } catch (e) {
        if (e instanceof WorkflowDraftError && e.code === 'scope_mismatch') return null
        throw e
      }
    }))
    return drafts.filter((d): d is WorkflowDraft => d !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
  }

  async function discardWorkflowDraft(id: string, projectId: string): Promise<WorkflowDraft> {
    return mutate(async () => {
      const draft = await readWorkflowDraft(id, projectId)
      if (draft.status === 'applied') throw new WorkflowDraftError('draft_applied', 'An applied proposal remains applied; discard only pending proposals.')
      if (draft.status === 'discarded') return draft
      draft.status = 'discarded'
      draft.updatedAt = timestamp()
      await deps.storage.writeUserJson(draftPath(id, projectId), draft)
      return copyJson(draft)
    })
  }

  return { readWorkflowSource, proposeWorkflowDraft, readWorkflowDraft, listWorkflowDrafts, applyWorkflowDraft, discardWorkflowDraft }
}

export type WorkflowDraftRepository = ReturnType<typeof createWorkflowDraftRepository>

type ComfyUserdata = Pick<typeof import('./comfy'), 'listUserFiles' | 'readUserJson' | 'writeUserJson' | 'writeUserText' | 'api'>

/** ComfyUI's overwrite=false is an existence check, not a cross-process exclusive create. */
export function createWorkflowDraftUserdataStorage(comfy: ComfyUserdata): WorkflowDraftStorage {
  return {
    listUserFiles: (dir) => comfy.listUserFiles(dir),
    readUserJson: (path, fallback) => comfy.readUserJson(path, fallback),
    writeUserJson: (path, data) => comfy.writeUserJson(path, data),
    writeUserText: (path, body) => comfy.writeUserText(path, body),
    async createUserText(path, body) {
      const response = await comfy.api(`/userdata/${encodeURIComponent(path)}?overwrite=false&full_info=false`, { method: 'POST', body })
      if (response.status === 409) return false
      if (!response.ok) throw new WorkflowDraftError('storage_create_failed', `Creating a new workflow failed: HTTP ${response.status}.`, { path, status: response.status })
      return true
    },
    withLock: (key, work) => typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request(key, work) : work(),
  }
}

export interface BrowserWorkflowDraftOptions {
  validateScope(scope: WorkflowDraftScope): boolean | Promise<boolean>
  /** Override only when the generation card uses a different backend's object_info inventory. */
  inventory?(classes: string[]): Promise<WorkflowNodeInventory>
}

/** The editor stays at the caller's seam; this module never changes selection or runs a graph. */
export async function createBrowserWorkflowDraftRepository(options: BrowserWorkflowDraftOptions): Promise<WorkflowDraftRepository> {
  const [comfy, markers] = await Promise.all([import('./comfy'), import('./customMarkers')])
  const currentProject = () => typeof location === 'undefined' ? null : new URL(location.href).searchParams.get('project')
  return createWorkflowDraftRepository({
    storage: createWorkflowDraftUserdataStorage(comfy),
    features: markers.CUSTOM_ACTIONS.map((a) => a.id),
    checkWorkflow: markers.checkWorkflow,
    validateScope: async (scope) => currentProject() === scope.projectId && await options.validateScope(scope) && currentProject() === scope.projectId,
    inventory: options.inventory ?? (async (classes) => {
      const rows = await Promise.all(classes.map(async (classType): Promise<[string, WorkflowNodeInfo] | null> => {
        const response = await comfy.api(`/object_info/${encodeURIComponent(classType)}`, { cache: 'no-store' })
        if (response.status === 404) return null
        if (!response.ok) throw new Error(`object_info ${classType}: HTTP ${response.status}`)
        const data: unknown = await response.json()
        return record(data) && own(data, classType) && record(data[classType]) ? [classType, data[classType] as WorkflowNodeInfo] : null
      }))
      return Object.fromEntries(rows.filter((row): row is [string, WorkflowNodeInfo] => row !== null))
    }),
  })
}
