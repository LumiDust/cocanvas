import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { posix } from 'node:path'
import { transformWithOxc } from 'vite'

const clone = (value) => structuredClone(value)
function atom(_name, initial) {
  let value = initial
  return { get: () => value, set: (next) => { value = next } }
}
const provider = (id, available = true) => ({ id, label: id, available, version: '', detail: '', logged_in: true, stateful: true, attachments: true, branch: true, models: [] })
const chat = (id, providerId = 'dsh-workbench', project = 'project-a') => ({ id, user: 'me', project, provider: providerId, title: id, run_mode: 'auto', pinned: false, archived: false, created_at: 1, updated_at: 1 })

async function harness() {
  const requests = []
  const workflow = { drafts: new Map(), calls: [] }
  const nativeSkills = []
  const listeners = new Map()
  const state = { chats: [], messages: new Map(), providers: [provider('dsh-workbench'), provider('local-llm')], settings: { 'bot-provider': 'dsh-workbench' } }
  const api = async (path, init = {}) => {
    assert(!path.includes('/prompt'), 'assistant actions never submit a GPU generation')
    const body = init.body ? JSON.parse(init.body) : undefined
    requests.push({ path, method: init.method ?? 'GET', body })
    let value = {}
    if (path === '/comfyart/bot/status') value = { enabled: state.settings['enable-mcp'] !== false && state.settings['enable-bot'] !== false, user: 'me', providers: clone(state.providers), settings: clone(state.settings), mcp_enabled: state.settings['enable-mcp'] !== false, agent_enabled: state.settings['enable-bot'] !== false, selected_provider: state.settings['bot-provider'] || 'dsh-workbench', connection_ready: true }
    else if (path === '/comfyart/settings') { if (init.method === 'PUT') state.settings = { ...state.settings, ...body }; value = state.settings }
    else if (path === '/comfyart/bot/probe') value = { enabled: false, user:'me', providers: clone(state.providers), settings: { ...state.settings, ...body.settings }, scope:'draft' }
    else if (path.startsWith('/comfyart/bot/chats?')) value = { chats: state.chats }
    else if (path === '/comfyart/bot/chats' && init.method === 'POST') {
      const created = chat('new-dsh-' + (state.chats.length + 1), body.provider, body.project)
      state.chats.push(created)
      value = { chat: created }
    } else if (/^\/comfyart\/bot\/chats\/[^/]+\/skills$/.test(path)) value = state.skills ?? { skills: [] }
    else if (path.startsWith('/comfyart/bot/chats/') && path.split('/').length === 5) {
      const id = path.split('/').at(-1)
      value = { chat: state.chats.find(c => c.id === id), messages: state.messages.get(id) ?? [] }
    }
    if (state.beforeResponse) await state.beforeResponse(path)
    return { ok: true, status: 200, json: async () => clone(value) }
  }
  const defs = new Map([
    ['custom:refVideo:Ref2VA.json', { id: 'custom:refVideo:Ref2VA.json', label: 'Ref2VA', files: [], desc: 'Verified custom file workflow', feature: 'refVideo', file: 'Ref2VA.json', video: true, available: true, sizeMode: 'fixed' }],
    ['custom:generate:Image.json', { id: 'custom:generate:Image.json', label: 'Image', files: [], desc: 'Verified custom image workflow', feature: 'generate', file: 'Image.json', available: true, sizeMode: 'editable', defaultSize: { width: 768, height: 512 } }],
  ])
  const selection = (id) => {
    const def = defs.get(id)
    return def?.feature ? { feature: def.feature, file: def.file } : null
  }
  const mocks = {
    'tldraw': { atom, react: () => () => {}, useValue: (...args) => typeof args[1] === 'function' ? args[1]() : args[0]?.get() },
    'react': { useEffect: () => {}, useRef: initial => ({ current: initial }), useState: initial => [initial, () => {}] },
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'fragment' },
    './comfy': { api, defaultTarget: () => 'local', setCloud: () => {}, setTarget: () => {}, refKind: src => /\.(mp4|webm)$/.test(src) ? 'video' : /\.(wav|mp3)$/.test(src) ? 'audio' : 'image' },
    './jobs': { resultsAtom: atom('', {}), errorText: e => String(e) },
    './notices': { notify: async () => {} },
    './ws': { onComfyEvent: (name, fn) => { listeners.set(name, fn); return () => listeners.delete(name) }, onReconnect: () => () => {} },
    './i18n': { t: (key) => key },
    './models': { loadModels: async () => {}, modelInventoryAtom: atom('', {status:'ready',files:[]}), modelOf: id => defs.get(id) ?? { id, label: id }, isVideo: id => !!defs.get(id)?.video, isInstalled: id => defs.get(id)?.available !== false, modelCandidates: video => [...defs.values()].filter(m => !!m.video === video) },
    './genOptions': { DURATIONS: [5, 10], QUALITIES: [['standard','Standard']], RATIOS: ['1:1','16:9'], RESOLUTIONS: ['1K','custom'], SHOTS: [], STYLES: [], VIDEO_RATIOS: ['16:9','1:1'], VIDEO_RESOLUTIONS: ['768p'] },
    './instances': { instancesAtom: atom('', []), instanceStatusAtom: atom('', {}), targetOptions: () => [['local','Local']] },
    './ui/Chips': { Chips: () => null },
    './ui/ModelPickerMenu.css': {},
    './ui/Popover': { Popover: ({children}) => children },
    './customWorkflows': { getWorkflowSelection: selection, loadWorkflowCatalog: async () => {} },
    './ui/AgentPanel': { chatViewAtom: atom('', 'closed') },
    './ui/icons': { Icons: {} },
    './workflowDrafts': { createBrowserWorkflowDraftRepository: async ({ validateScope }) => ({
      readWorkflowSource: async args => ({ ...args, workflow: { sampler: { class_type: 'Sampler', inputs: { steps: 30 } } }, sourceHash: 'hash-original' }),
      proposeWorkflowDraft: async args => {
        assert.equal(await validateScope(args), true)
        const draft = { ...args, id: 'draft-one', status: 'pending', createdAt: '2026-11-28', review: { valid: true, errors: [], warnings: [], changes: [{ kind: 'input-changed', nodeId: 'sampler', input: 'steps', before: 30, after: 20, text: 'sampler.steps: 30 → 20' }], humanReadable: 'sampler.steps: 30 → 20' } }
        workflow.drafts.set(draft.id, draft); workflow.calls.push(['propose', clone(args)]); return draft
      },
      readWorkflowDraft: async id => workflow.drafts.get(id),
      listWorkflowDrafts: async () => [...workflow.drafts.values()],
      applyWorkflowDraft: async (id, projectId, confirmation) => { workflow.calls.push(['apply', id, projectId, confirmation]); return { feature: 'refVideo', file: 'Reviewed.json', modelId: 'custom:refVideo:Reviewed.json' } },
      discardWorkflowDraft: async id => { workflow.drafts.get(id).status = 'discarded'; return workflow.drafts.get(id) },
    }) },
  }
  const context = vm.createContext({ console, structuredClone, URLSearchParams, window: { location: { search: '?project=project-a' } }, Date, Math, crypto: globalThis.crypto })
  const cache = new Map()
  async function load(name, parent) {
    if (name.startsWith('.') && parent?.identifier?.startsWith('.')) name = './' + posix.normalize(posix.join(posix.dirname(parent.identifier), name)).replace(/^\.\//, '')
    if (cache.has(name)) return cache.get(name)
    let module
    if (mocks[name]) {
      const exports = mocks[name]
      module = new vm.SyntheticModule(Object.keys(exports), function () { for (const [key, value] of Object.entries(exports)) this.setExport(key, value) }, { context, identifier: name })
    } else {
      const ext = name === './workbenchAssistant' || name.startsWith('./ui/') ? '.tsx' : '.ts'
      const source = await readFile(new URL('../src/' + name.slice(2) + ext, import.meta.url), 'utf8')
      const output = (await transformWithOxc(source, name + ext, { jsx: { runtime: 'automatic' } })).code
      module = new vm.SourceTextModule(output, { context, identifier: name })
    }
    cache.set(name, module)
    await module.link(load)
    await module.evaluate()
    return module
  }
  const bot = (await load('./bot')).namespace
  const ready = async () => { bot.startBot('project-a', () => false); await bot.refreshBot() }
  return { bot, load, ready, requests, state, defs, workflow, emitBot: e => listeners.get('comfyart-bot')?.(e) }
}

function editorFixture() {
  let shape = { id: 'shape:card-a', type: 'generator', props: { prompt: 'a person by the lake', workflow: 'custom:refVideo:Ref2VA.json', ratio: '16:9', resolution: 'custom', cw: 640, ch: 384, duration: 5 }, meta: { refs: ['face.png', 'walk.mp4'], videoMode: 'refs' } }
  const writes = [], history = []
  return {
    getShape: id => id === shape.id ? shape : undefined,
    updateShape(patch) { writes.push(clone(patch)); shape = { ...shape, ...patch, props: { ...shape.props, ...patch.props }, meta: { ...shape.meta, ...patch.meta } } },
    markHistoryStoppingPoint: name => history.push(name),
    get shape() { return shape }, writes, history,
  }
}

test('saved Agent flags and selected provider are hydrated from the original status response together', async () => {
  const h = await harness(); await h.ready()
  h.state.settings = { 'enable-mcp': false, 'enable-bot': false, 'bot-provider': 'local-llm' }
  await h.bot.loadProviders()
  assert.equal(h.bot.botEnabledAtom.get(), false)
  assert.equal(h.bot.settingsAtom.get()['enable-mcp'], false)
  assert.equal(h.bot.selectedProviderId(), 'local-llm')
  assert.equal(h.bot.providersAtom.get()[0].id, 'dsh-workbench')
  assert.match(h.bot.dshConnectionIssue(), /启用|设置/)
})

test('saving original settings refreshes enabled state and provider/model selection without a page reload', async () => {
  const h = await harness(); await h.ready()
  await h.bot.saveSettings({ 'enable-mcp': false, 'enable-bot': false })
  assert.equal(h.bot.botEnabledAtom.get(), false)
  await h.bot.saveSettings({ 'enable-mcp': true, 'enable-bot': true, 'bot-provider': 'local-llm', 'bot-model-local-llm':'chosen-model' })
  assert.equal(h.bot.botEnabledAtom.get(), true)
  assert.equal(h.bot.selectedProviderId(), 'local-llm')
  assert.equal(h.bot.settingsAtom.get()['bot-model-local-llm'], 'chosen-model')
})

test('an old disabled detection response cannot undo newly saved original activation', async () => {
  const h = await harness(); await h.ready()
  h.state.settings = { ...h.state.settings, 'enable-mcp':false,'enable-bot':false }
  let release, entered
  const gate = new Promise(resolve => { release=resolve })
  const started = new Promise(resolve => { entered=resolve })
  let paused=false
  h.state.beforeResponse = async path => { if (path==='/comfyart/bot/status'&&!paused) { paused=true;entered();await gate } }
  const stale = h.bot.loadProviders()
  await started
  await h.bot.saveSettings({'enable-mcp':true,'enable-bot':true})
  release(); await stale
  assert.equal(h.bot.botEnabledAtom.get(),true)
  assert.equal(h.bot.settingsAtom.get()['enable-bot'],true)
})

test('probing an unsaved original settings draft does not mutate active settings', async () => {
  const h = await harness(); await h.ready()
  const before = clone(h.bot.settingsAtom.get())
  const result = await h.bot.probeSettings({ 'bot-dsh-bridge-descriptor':'E:/new/bridge.json', 'enable-mcp':true, 'enable-bot':true })
  assert.equal(result.scope, 'draft')
  assert.equal(result.settings['bot-dsh-bridge-descriptor'], 'E:/new/bridge.json')
  assert.deepEqual(h.bot.settingsAtom.get(), before)
  assert.equal(h.requests.filter(r => r.path === '/comfyart/settings' && r.method === 'PUT').length, 0)
})

test('history snapshot arriving after websocket turn start never erases live messages or busy state', async () => {
  const h = await harness(); await h.ready()
  h.state.chats = [chat('dsh-one')]
  await h.bot.loadChats()
  let resolveRead, markStarted
  const gate = new Promise(resolve => { resolveRead = resolve })
  const started = new Promise(resolve => { markStarted = resolve })
  h.state.beforeResponse = async path => { if (path === '/comfyart/bot/chats/dsh-one') { markStarted(); await gate } }
  const read = h.bot.openChat('dsh-one')
  await started
  const user = { id:'u1',chat_id:'dsh-one',role:'user',blocks:[{type:'text',text:'new task'}],status:'done' }
  const assistant = { id:'a1',chat_id:'dsh-one',role:'assistant',blocks:[],status:'streaming' }
  h.emitBot({event:'turn_start',chat_id:'dsh-one',user_message:user,assistant_message:assistant})
  h.emitBot({event:'turn_delta',chat_id:'dsh-one',message_id:'a1',text:'live answer'})
  resolveRead(); await read
  assert.equal(h.bot.currentChat().busy, true)
  assert.equal(h.bot.messagesAtom.get().at(-1).id, 'a1')
  assert.equal(h.bot.messagesAtom.get().at(-1).blocks[0].text, 'live answer')
})

test('prompt proposal persists without overwriting and adoption changes only prompt with undo point', async () => {
  const h = await harness(); await h.ready()
  const assistant = (await h.load('./workbenchAssistant')).namespace
  const editor = editorFixture()
  const before = clone(editor.shape.props)
  const context = assistant.getGeneratorContext(editor, 'shape:card-a')
  assert.equal(context.workflow.file, 'Ref2VA.json')
  assert.equal(context.mode, 'refs')
  assistant.proposeGeneratorPrompt(editor, { id: 'shape:card-a', prompt: 'A person walks beside a still lake.', source_prompt: before.prompt, source_workflow: before.workflow, note: 'Clarified motion' })
  assert.equal(editor.shape.props.prompt, before.prompt)
  assert.equal(editor.shape.meta.workbenchPromptDraft.prompt, 'A person walks beside a still lake.')
  assistant.applyGeneratorPromptDraft(editor, 'shape:card-a')
  assert.deepEqual(editor.shape.props, { ...before, prompt: 'A person walks beside a still lake.' })
  assert.equal(editor.history.length > 0, true)
  assert.equal(h.requests.some(r => r.path.endsWith('/send') || r.path.includes('/prompt')), false)
})

test('stale prompt and workflow protect proposal receipt and adoption', async () => {
  const h = await harness(); await h.ready()
  const assistant = (await h.load('./workbenchAssistant')).namespace
  for (const patch of [{ prompt: 'edited while waiting' }, { workflow: 'custom:generate:Image.json' }]) {
    const editor = editorFixture()
    assistant.proposeGeneratorPrompt(editor, { id: editor.shape.id, prompt: 'improved', source_prompt: editor.shape.props.prompt })
    editor.updateShape({ props: patch })
    assert.equal(assistant.isGeneratorPromptDraftStale(editor, editor.shape.id), true)
    assert.throws(() => assistant.applyGeneratorPromptDraft(editor, editor.shape.id), /已变化/)
    assert.notEqual(editor.shape.props.prompt, 'improved')
  }
  const editor = editorFixture()
  assert.throws(() => assistant.proposeGeneratorPrompt(editor, { id: editor.shape.id, prompt: 'improved', source_prompt: 'old description' }), /已变化/)
  assert.equal(editor.writes.length, 0)
})

test('generator shortcuts send full card and pinned workflow to the same project DSH transport', async () => {
  const h = await harness(); h.state.chats.push(chat('dsh')); await h.ready(); await h.bot.openChat('dsh')
  const assistant = (await h.load('./workbenchAssistant')).namespace
  const editor = editorFixture()
  await assistant.sendGeneratorAssistantTask(editor, editor.shape.id, 'optimize')
  const sent = h.requests.filter(r => r.path.endsWith('/send'))
  assert.equal(sent.length, 1)
  assert.equal(sent[0].path, '/comfyart/bot/chats/dsh/send')
  const context = JSON.parse(sent[0].body.context)
  assert.equal(context.id, 'shape:card-a')
  assert.equal(context.prompt, 'a person by the lake')
  assert.equal(context.workflow.id, 'custom:refVideo:Ref2VA.json')
  assert.equal(context.workflow.file, 'Ref2VA.json')
  assert.equal(context.mode, 'refs')
  assert.equal(sent[0].body.refs.length, 0)
  assert.equal(context.refs.length, 2)
  assert.equal(context.refs[0].src, 'face.png')
  assert.equal(context.refs[1].src, 'walk.mp4')
  assert.match(sent[0].body.text, /h3-prompt-writing/)
  assert.match(sent[0].body.text, /仅给提案，不生成、不直接覆盖文件/)
  assert.equal(sent[0].body.skill, undefined)
  editor.updateShape({ props: { prompt: '   ' } })
  await assert.rejects(assistant.sendGeneratorAssistantTask(editor, editor.shape.id, 'optimize'), /先填写/)
  assert.equal(h.requests.filter(r => r.path.endsWith('/send')).length, 1)
})

test('file workflow selection carries its exact id, feature mode, and editable default dimensions', async () => {
  const h = await harness(); await h.ready()
  const assistant = (await h.load('./workbenchAssistant')).namespace
  const image = assistant.modelSelectionPatch('custom:generate:Image.json')
  assert.equal(image.props.workflow, 'custom:generate:Image.json')
  assert.equal(image.props.resolution, 'custom')
  assert.equal(image.props.cw, 768)
  assert.equal(image.props.ch, 512)
  assert.equal(image.meta.videoMode, null)
  const video = assistant.modelSelectionPatch('custom:refVideo:Ref2VA.json')
  assert.equal(video.props.workflow, 'custom:refVideo:Ref2VA.json')
  assert.equal(video.meta.videoMode, 'refs')
  assert.equal(video.props.cw, undefined)
})

test('workflow MCP read/propose only creates an autosaved review and applies only after explicit adoption', async () => {
  const h = await harness(); await h.ready()
  const assistant = (await h.load('./workbenchAssistant')).namespace
  const editor = editorFixture()
  const source = await assistant.handleWorkflowDraftCommand(editor, { action: 'read', target_id: editor.shape.id })
  assert.equal(source.file, 'Ref2VA.json')
  const draft = await assistant.handleWorkflowDraftCommand(editor, { action: 'propose', target_id: editor.shape.id, feature: 'refVideo', file: 'Ref2VA.json', name: 'Reviewed', workflow: { sampler: { inputs: { steps: 20 } } }, source_hash: source.sourceHash })
  assert.equal(draft.id, 'draft-one')
  assert.equal(editor.shape.meta.workbenchWorkflowDraftId, 'draft-one')
  assert.equal(editor.shape.props.workflow, 'custom:refVideo:Ref2VA.json')
  assert.equal(h.workflow.calls.some(c => c[0] === 'apply'), false)
  await assistant.applyGeneratorWorkflowDraft(editor, editor.shape.id, draft.id, { confirmed: true })
  assert.equal(editor.shape.props.workflow, 'custom:refVideo:Reviewed.json')
  assert.equal(editor.shape.meta.videoMode, 'refs')
  assert.equal(h.workflow.calls.at(-1)[3].confirmed, true)
  assert.equal(h.requests.some(r => r.path.endsWith('/send') || r.path.includes('/prompt')), false)
})

test('fixed workflow dimensions show workflow-owned size rather than ineffective ratio or width controls', async () => {
  const h = await harness(); await h.ready()
  const ui = (await h.load('./ui/GenSettings')).namespace
  const p = { ...editorFixture().shape.props, count: 1, style: '' }
  assert.match(ui.settingsSummary(p, true), /工作流内设置/)
  const tree = ui.GenSettings({ p, video: true, quality: false, update: () => {} })
  const serialized = JSON.stringify(tree)
  assert.match(serialized, /工作流内设置/)
  assert.equal(serialized.includes('16:9'), false)
  assert.equal(serialized.includes('genSettings.resolution'), false)
})

test('workflow adoption rejects changed target binding before saving any workflow', async () => {
  const h = await harness(); await h.ready()
  const assistant = (await h.load('./workbenchAssistant')).namespace
  const editor = editorFixture()
  const draft = await assistant.handleWorkflowDraftCommand(editor, { action: 'propose', target_id: editor.shape.id, name: 'Reviewed', workflow: {} })
  editor.updateShape({ props: { workflow: 'custom:generate:Image.json' } })
  await assert.rejects(assistant.applyGeneratorWorkflowDraft(editor, editor.shape.id, draft.id, { confirmed: true }), /已变化/)
  assert.equal(h.workflow.calls.some(c => c[0] === 'apply'), false)
  await assert.rejects(assistant.handleWorkflowDraftCommand(editor, { action: 'apply', target_id: editor.shape.id }), /页面操作/)
})

test('concurrent generator entries create exactly one DSH project chat', async () => {
  const h = await harness(); await h.ready()
  const [first, second] = await Promise.all([h.bot.ensureDshProjectChat(), h.bot.ensureDshProjectChat()])
  assert.equal(first.id, second.id)
  assert.equal(h.requests.filter(r => r.path === '/comfyart/bot/chats' && r.method === 'POST').length, 1)
})

test('same-page review exposes original/new text and explicit adoption separately from generation', async () => {
  const h = await harness(); await h.ready()
  const assistant = (await h.load('./workbenchAssistant')).namespace
  const editor = editorFixture()
  assistant.proposeGeneratorPrompt(editor, { id: editor.shape.id, prompt: 'A clear revised description', source_prompt: editor.shape.props.prompt })
  const tree = assistant.GeneratorAssistantActions({ editor, id: editor.shape.id })
  const content = JSON.stringify(tree)
  for (const text of ['AI 优化', '改工作流', '原描述', '新描述', 'a person by the lake', 'A clear revised description', '采用描述', 'DSH 项目助手']) assert.equal(content.includes(text), true, text)
  assert.equal((content.match(/ca-workbench__action--ai/g) ?? []).length, 1)
  assert.equal(h.requests.some(r => r.path.includes('/prompt')), false)
})

test('workflow adoption leaves a newly selected card untouched when selection changes during save', async () => {
  const h = await harness(); await h.ready()
  const assistant = (await h.load('./workbenchAssistant')).namespace
  const editor = editorFixture()
  let selected = [editor.shape.id]
  editor.getSelectedShapeIds = () => selected
  const draft = await assistant.handleWorkflowDraftCommand(editor, { action: 'propose', target_id: editor.shape.id, name: 'Reviewed', workflow: {} })
  // The external storage seam advances selection while the confirmed save is in flight.
  const original = h.workflow.calls.push.bind(h.workflow.calls)
  h.workflow.calls.push = (...items) => { if (items.some(item => item[0] === 'apply')) selected = ['shape:other']; return original(...items) }
  await assert.rejects(assistant.applyGeneratorWorkflowDraft(editor, editor.shape.id, draft.id, { confirmed: true }), /生成卡已变化/)
  assert.equal(editor.shape.props.workflow, 'custom:refVideo:Ref2VA.json')
})

test('workflow menu keeps usable file candidates clickable while explaining unavailable built-in H3', async () => {
  const h = await harness(); await h.ready()
  h.defs.set('t2v-minimax-h3.api.json', { id: 't2v-minimax-h3.api.json', label: 'MiniMax H3 built-in', files: ['fl2va.safetensors'], desc: 'Preset template', video: true, available: false, missing: ['fl2va.safetensors'] })
  const ui = (await h.load('./ui/GenSettings')).namespace
  const picks = []
  const tree = ui.ModelPill({ models: [], model: h.defs.get('custom:refVideo:Ref2VA.json'), onPick: id => picks.push(id) })
  const buttons = []
  const visit = node => { if (!node || typeof node !== 'object') return; if (typeof node.type === 'function') { visit(node.type(node.props)); return } if (node.type === 'button') buttons.push(node); for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(visit); else if (value && typeof value === 'object') visit(value) }
  visit(tree)
  const available = buttons.find(b => JSON.stringify(b).includes('Ref2VA'))
  const unavailable = buttons.find(b => JSON.stringify(b).includes('fl2va.safetensors'))
  assert.equal(available.props.disabled, false)
  assert.equal(unavailable.props.disabled, true)
  available.props.onClick()
  assert.deepEqual(picks, ['custom:refVideo:Ref2VA.json'])
})

test('missing DSH provider never silently selects or sends to a local model', async () => {
  const h = await harness(); h.state.providers = [provider('local-llm')]; h.state.settings = {}; await h.ready()
  assert.equal(h.bot.defaultProvider(), 'dsh-workbench')
  await assert.rejects(h.bot.sendMessage({ text: 'hello', refs: [], docs: [], kits: [] }), /连接模块未就绪/)
  assert.equal(h.requests.some(r => r.path.endsWith('/send') || r.path === '/comfyart/bot/chats'), false)
})

test('a mismatched reopened chat never redirects a DSH generator task to local transport', async () => {
  const h = await harness(); await h.ready()
  h.bot.chatsAtom.set([chat('stale-dsh')])
  h.state.chats = [chat('stale-dsh', 'local-llm')]
  await assert.rejects(h.bot.ensureDshProjectChat(), /会话不匹配/)
  assert.equal(h.requests.some(r => r.path.endsWith('/send')), false)
})

test('reference context enables canvas references without claiming native binary attachment support', async () => {
  const h = await harness(); h.state.providers[0].attachments = false; h.state.providers[0].reference_context = true; await h.ready()
  assert.equal(h.bot.canAttach(), true)
  assert.equal(h.bot.providerReferenceContextOnly(), true)
  assert.equal(h.bot.selectedProvider().attachments, false)
  assert.match(h.bot.REFERENCE_CONTEXT_NOTICE, /元数据/)
  assert.match(h.bot.REFERENCE_CONTEXT_NOTICE, /view_canvas/)
  h.state.providers[0].reference_context = false; await h.bot.loadProviders()
  assert.equal(h.bot.canAttach(), false)
  assert.equal(h.bot.providerReferenceContextOnly(), false)
})

test('DSH native skill menu uses project catalog and never falls back to ComfyArt flattened skills', async () => {
  const h = await harness(); h.state.chats.push(chat('dsh')); await h.ready(); await h.bot.openChat('dsh')
  h.state.skills = { skills: [{ name: 'h3-prompt-writing', description: 'Write MiniMax H3 prompts' }, { name: 'codebase-design', description: 'Deep modules' }], source: 'dsh-native', session_id: 'native-session' }
  const catalog = await h.bot.loadDshProjectSkills('dsh', 'project-a')
  assert.equal(catalog.source, 'dsh-native')
  assert.equal(catalog.skills.length, 2)
  assert.equal(h.requests.at(-1).path, '/comfyart/bot/chats/dsh/skills')
  h.state.skills = { error: 'native skills unavailable' }
  await assert.rejects(h.bot.loadDshProjectSkills('dsh', 'project-a'), /native skills unavailable/)
  assert.equal(h.bot.selectedProviderId(), 'dsh-workbench')
})

test('generator tasks reuse current DSH chat, isolate local history, and fail without fallback', async () => {
  const h = await harness()
  h.state.chats.push(chat('local', 'local-llm'), chat('dsh'))
  h.state.messages.set('local', [{ id: 'old', role: 'user', blocks: [{ type: 'text', text: 'keep my history' }] }])
  await h.ready()
  await h.bot.openChat('dsh')
  assert.equal((await h.bot.ensureDshProjectChat()).id, 'dsh')
  assert.equal(h.requests.filter(r => r.path === '/comfyart/bot/chats' && r.method === 'POST').length, 0)
  await h.bot.openChat('local')
  assert.equal((await h.bot.ensureDshProjectChat()).id, 'dsh')
  assert.equal(h.state.chats.find(c => c.id === 'local').provider, 'local-llm')
  assert.equal(h.state.messages.get('local')[0].blocks[0].text, 'keep my history')
  h.bot.chatsAtom.set([chat('local', 'local-llm')])
  await h.bot.openChat('local')
  const created = await h.bot.ensureDshProjectChat()
  assert.equal(created.provider, 'dsh-workbench')
  assert.equal(created.project, 'project-a')
  assert.equal(h.bot.dshSessionAtom.get().newSession, true)
  h.state.providers[0].available = false
  await h.bot.loadProviders()
  const count = h.requests.length
  await assert.rejects(h.bot.ensureDshProjectChat(), /连接模块未就绪/)
  assert.equal(h.requests.length, count)
  assert.equal(h.bot.defaultProvider(), 'dsh-workbench')
})

test('saved DSH provider remains selected while its connection probe is unavailable', async () => {
  const h = await harness()
  h.state.providers[0].available = false
  await h.ready()
  assert.equal(h.bot.defaultProvider(), 'dsh-workbench')
})
