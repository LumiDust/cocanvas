import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { transformWithOxc } from 'vite'

function atom(_name, initial) {
  let value = initial
  return { get: () => value, set: next => { value = next } }
}
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node?.props?.children ?? '')

// A host adapter for the public React render/event seam. It never inspects form state.
function renderer(component, initialProps) {
  const instances = new Map()
  let current, hook = 0, dirty = false, root, props = initialProps, effects = [], seen
  const react = {
    useState(initial) {
      const instance = current, index = hook++
      if (!(index in instance.hooks)) instance.hooks[index] = typeof initial === 'function' ? initial() : initial
      return [instance.hooks[index], next => { instance.hooks[index] = typeof next === 'function' ? next(instance.hooks[index]) : next; dirty = true }]
    },
    useRef(initial) {
      const index = hook++
      return current.hooks[index] ?? (current.hooks[index] = { current: initial })
    },
    useEffect(effect, deps) {
      const instance = current, index = hook++, previous = instance.hooks[index]
      if (!previous || !deps || deps.some((value, i) => !Object.is(value, previous.deps?.[i]))) {
        instance.hooks[index] = { deps, cleanup: previous?.cleanup }
        effects.push(() => { previous?.cleanup?.(); instance.hooks[index].cleanup = effect() })
      }
    },
  }
  function expand(node, path) {
    if (Array.isArray(node)) return node.map((child, i) => expand(child, path + '.' + i))
    if (!node || typeof node !== 'object') return node
    if (typeof node.type === 'function') {
      const id = path + ':' + node.type.name + ':' + (node.key ?? '')
      seen.add(id)
      const instance = instances.get(id) ?? { hooks: [] }
      instances.set(id, instance)
      current = instance; hook = 0
      return expand(node.type(node.props), id)
    }
    return { ...node, props: { ...node.props, children: expand(node.props?.children, path + '.children') } }
  }
  function render(nextProps) {
    if (nextProps) props = nextProps
    for (let round = 0; round < 30; round++) {
      dirty = false; effects = []; seen = new Set()
      root = expand({ type: component, props }, 'root')
      for (const [id, instance] of instances) if (!seen.has(id)) {
        instance.hooks.forEach(value => value?.cleanup?.()); instances.delete(id)
      }
      effects.forEach(effect => effect())
      if (!dirty) return root
    }
    throw new Error('render did not settle')
  }
  const nodes = () => {
    const found = []
    function visit(node) { if (Array.isArray(node)) node.forEach(visit); else if (node && typeof node === 'object') { found.push(node); visit(node.props?.children) } }
    visit(root); return found
  }
  return {
    react, render, nodes,
    async flush() { for (let i = 0; i < 5; i++) { await new Promise(done => setImmediate(done)); render() } },
    input(name, value) { const input = nodes().find(node => node.type === 'input' && node.props.name === name); assert(input, 'input ' + name); input.props.onChange({ target: { value } }); render() },
    click(label) { const button = nodes().find(node => node.type === 'button' && text(node) === label); assert(button, 'button ' + label); assert(!button.props.disabled, label + ' is enabled'); button.props.onClick(); render() },
    submit() { const form = nodes().find(node => node.type === 'form'); assert(form); form.props.onSubmit({ preventDefault() {} }); render() },
    content: () => text(root),
  }
}

async function harness({ workspace = { name: 'suggested', path: 'E:/Suggested', exists: true, chosen: false } } = {}) {
  const requests = [], errors = [], events = []
  const document = { name: 'Original title' }
  const state = { project: 'P', agents: [], agent_ready: false, default_agent: '', backend: { url: 'http://127.0.0.1:1', reachable: false }, workspace }
  const server = { read: async () => Response.json(state), save: async () => Response.json({ saved: true }), directories: async () => Response.json({ path:'E:/Project',parent:'E:/',roots:[{name:'E:',path:'E:/'}],directories:[{name:'素材',path:'E:/Project/素材'}],has_more:false,next_offset:null }), flush: async () => {} }
  const saveStateAtom = atom('save state', { state: 'saved' })
  let flushes = 0, updates = 0, ui
  const editor = { getDocumentSettings: () => document, updateDocumentSettings: value => { Object.assign(document, value); updates++ } }
  const api = async (path, init = {}) => {
    const request = { path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined, signal: init.signal }
    requests.push(request)
    if (path.startsWith('/comfyart/workbench/directories?')) return server.directories(request)
    return request.method === 'POST' ? server.save(request) : server.read(request)
  }
  const jsx = (type, props, key) => ({ type, props, key })
  const modules = {
    react: { useState: (...args) => ui.react.useState(...args), useEffect: (...args) => ui.react.useEffect(...args), useRef: (...args) => ui.react.useRef(...args) },
    tldraw: { atom, useValue: (...args) => typeof args[1] === 'function' ? args[1]() : args[0].get() },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    './comfy': { api },
    './autosave': { saveStateAtom, saveNow: async () => { flushes++; await server.flush() } },
    './ui/Modal': { Modal: props => jsx('modal', props) },
    './ui/ProjectSettings.css': {},
    './ui/DirectoryPicker.css': {},
    './ui/icons': { Icons:{folder:'folder'} },
    './ui/escape': { useEscape: () => {} },
  }
  const context = vm.createContext({ console, AbortController, AbortSignal, URLSearchParams, encodeURIComponent, window: { dispatchEvent: event => { events.push(event); return true } }, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail } } })
  const cache = new Map()
  async function load(name, parent) {
    if (name.startsWith('.') && parent) name = './' + posix.normalize(posix.join(posix.dirname(parent.identifier), name))
    if (cache.has(name)) return cache.get(name)
    let module
    if (modules[name]) {
      const values = modules[name]
      module = new vm.SyntheticModule(Object.keys(values), function () { for (const [key, value] of Object.entries(values)) this.setExport(key, value) }, { context, identifier: name })
    } else {
      const filename = name.startsWith('./ui/') ? name + '.tsx' : name + '.ts'
      const source = await readFile(new URL('../src/' + filename.slice(2), import.meta.url), 'utf8')
      const output = await transformWithOxc(source, filename, { jsx: { runtime: 'automatic' } })
      module = new vm.SourceTextModule(output.code, { context, identifier: name })
    }
    cache.set(name, module)
    await module.link((specifier, parentModule) => load(specifier, parentModule))
    return module
  }
  const module = await load('./ui/ProjectSettings')
  await module.evaluate()
  const { ProjectSettings, projectSettingsOpenAtom } = module.namespace
  const props = { editor, projectId: 'P', onError: message => errors.push(message) }
  ui = renderer(ProjectSettings, props)
  projectSettingsOpenAtom.set(true)
  ui.render(); await ui.flush()
  return { ui, props, editor, document, server, state, requests, errors, events, saveStateAtom, projectSettingsOpenAtom, counts: () => ({ updates, flushes }), workspaceWrites: () => requests.filter(request => request.method === 'POST') }
}

test('project name alone saves the actual document without inventing a workspace', async () => {
  const app = await harness()
  assert.equal(app.ui.nodes().find(node => node.props?.name === 'workspace-name').props.value, '')
  assert.equal(app.ui.nodes().find(node => node.props?.name === 'workspace-path').props.value, '')
  app.ui.input('project-name', 'Film A')
  assert.equal(app.document.name, 'Original title', 'draft editing performs no rename')
  app.ui.submit(); await app.ui.flush()
  assert.equal(app.document.name, 'Film A')
  assert.deepEqual(app.counts(), { updates: 1, flushes: 1 })
  assert.equal(app.workspaceWrites().length, 0)
  assert.equal(app.projectSettingsOpenAtom.get(), false)
})


test('new directory needs an explicit second action before workspace acceptance and project rename', async () => {
  const app = await harness()
  app.server.save = async request => Response.json(request.body.create ? { saved: true, created: true } : { needs_confirmation: true, created: false })
  app.ui.input('project-name', 'Film B')
  app.ui.input('workspace-name', ' My assets ')
  app.ui.input('workspace-path', ' E:/Projects/Film B ')
  app.ui.submit(); await app.ui.flush()
  assert.equal(app.projectSettingsOpenAtom.get(), true)
  assert.equal(app.document.name, 'Original title', 'project rename waits for workspace acceptance')
  assert.deepEqual(app.workspaceWrites().map(request => request.body), [{ project: 'P', name: 'My assets', path: 'E:/Projects/Film B', create: false }])
  assert.match(app.ui.content(), /目录尚不存在/)
  app.ui.click('创建目录并保存'); await app.ui.flush()
  assert.deepEqual(app.workspaceWrites().map(request => request.body.create), [false, true])
  assert.equal(app.document.name, 'Film B')
  assert.equal(app.projectSettingsOpenAtom.get(), false)
  assert.deepEqual(app.events.map(event => ({ type: event.type, project: event.detail.project })), [{ type: 'cocanvas-workspace-changed', project: 'P' }])
  assert(app.requests.every(request => request.path.startsWith('/comfyart/workbench/')), 'settings neither create nor rebind chats')
})


test('replacing the editor aborts an old workspace save and opens the current document title', async () => {
  const app = await harness()
  const pending = deferred()
  app.server.save = () => pending.promise
  app.ui.input('project-name', 'Stale draft')
  app.ui.input('workspace-name', 'Old workspace')
  app.ui.input('workspace-path', 'E:/Old')
  app.ui.submit(); await app.ui.flush()
  const replacement = { name: 'Replacement title' }
  const replacementEditor = { getDocumentSettings: () => replacement, updateDocumentSettings: value => Object.assign(replacement, value) }
  app.ui.render({ ...app.props, editor: replacementEditor })
  await app.ui.flush()
  assert.equal(app.workspaceWrites()[0].signal.aborted, true)
  assert.equal(app.ui.nodes().find(node => node.props?.name === 'project-name').props.value, 'Replacement title')
  pending.resolve(Response.json({ saved: true })); await app.ui.flush()
  assert.equal(app.document.name, 'Original title')
  assert.equal(replacement.name, 'Replacement title')
  assert.equal(app.projectSettingsOpenAtom.get(), true)
  assert.equal(app.events.length, 0)
})


test('editing any draft field discards the old directory creation confirmation', async t => {
  for (const [field, value] of [['project-name', 'Revised title'], ['workspace-name', 'Revised workspace'], ['workspace-path', 'E:/Revised']]) await t.test(field, async () => {
    const app = await harness()
    app.server.save = async () => Response.json({ needs_confirmation: true })
    app.ui.input('workspace-name', 'Assets')
    app.ui.input('workspace-path', 'E:/Missing')
    app.ui.submit(); await app.ui.flush()
    assert.match(app.ui.content(), /目录尚不存在/)
    app.ui.input(field, value)
    assert(!app.ui.content().includes('目录尚不存在'))
    app.ui.submit(); await app.ui.flush()
    assert.deepEqual(app.workspaceWrites().map(request => request.body.create), [false, false])
    assert.equal(app.document.name, 'Original title')
  })
})

test('canceling a draft or directory confirmation performs no project or workspace write', async () => {
  const app = await harness()
  app.ui.input('project-name', 'Canceled title')
  app.ui.input('workspace-name', 'Canceled workspace')
  app.ui.input('workspace-path', 'E:/Canceled')
  app.ui.click('取消'); await app.ui.flush()
  assert.equal(app.document.name, 'Original title')
  assert.deepEqual(app.counts(), { updates: 0, flushes: 0 })
  assert.equal(app.workspaceWrites().length, 0)
  assert.equal(app.events.length, 0)
  assert.equal(app.projectSettingsOpenAtom.get(), false)

  app.projectSettingsOpenAtom.set(true); app.ui.render(); await app.ui.flush()
  app.server.save = async () => Response.json({ needs_confirmation: true })
  app.ui.input('workspace-name', 'Assets'); app.ui.input('workspace-path', 'E:/Missing')
  app.ui.submit(); await app.ui.flush()
  app.ui.click('取消创建'); await app.ui.flush()
  assert.deepEqual(app.workspaceWrites().map(request => request.body.create), [false])
  assert.equal(app.document.name, 'Original title')
  assert(!app.ui.content().includes('目录尚不存在'))
})

test('closing during a workspace request aborts it and a late success cannot rename or close a reopened dialog', async () => {
  const app = await harness()
  const pending = deferred()
  app.server.save = () => pending.promise
  app.ui.input('project-name', 'Stale title'); app.ui.input('workspace-name', 'Assets'); app.ui.input('workspace-path', 'E:/Assets')
  app.ui.submit(); await app.ui.flush()
  app.ui.click('取消'); await app.ui.flush()
  assert.equal(app.workspaceWrites()[0].signal.aborted, true)
  app.projectSettingsOpenAtom.set(true); app.ui.render(); await app.ui.flush()
  app.ui.input('project-name', 'Fresh draft')
  pending.resolve(Response.json({ saved: true })); await app.ui.flush()
  assert.equal(app.document.name, 'Original title')
  assert.deepEqual(app.counts(), { updates: 0, flushes: 0 })
  assert.equal(app.projectSettingsOpenAtom.get(), true)
  assert.equal(app.ui.nodes().find(node => node.props?.name === 'project-name').props.value, 'Fresh draft')
  assert.equal(app.events.length, 0)
})

test('changing projects ignores a late success from the previous project', async () => {
  const app = await harness()
  const pending = deferred()
  app.server.save = () => pending.promise
  app.ui.input('workspace-name', 'Old assets'); app.ui.input('workspace-path', 'E:/Old')
  app.ui.submit(); await app.ui.flush()
  const nextDocument = { name: 'Next project' }
  const nextEditor = { getDocumentSettings: () => nextDocument, updateDocumentSettings: value => Object.assign(nextDocument, value) }
  app.server.read = async () => Response.json({ ...app.state, project: 'Q', workspace: { name: 'Next assets', path: 'E:/Next', chosen: true, exists: true } })
  app.ui.render({ ...app.props, editor: nextEditor, projectId: 'Q' }); await app.ui.flush()
  pending.resolve(Response.json({ saved: true })); await app.ui.flush()
  assert.equal(app.workspaceWrites()[0].signal.aborted, true)
  assert.equal(app.document.name, 'Original title')
  assert.equal(nextDocument.name, 'Next project')
  assert.equal(app.ui.nodes().find(node => node.props?.name === 'workspace-path').props.value, 'E:/Next')
  assert.equal(app.projectSettingsOpenAtom.get(), true)
  assert.equal(app.events.length, 0)
})

test('late project reads after closing cannot overwrite a newly opened draft', async () => {
  const app = await harness()
  app.ui.click('取消'); await app.ui.flush()
  const pending = deferred()
  app.server.read = () => pending.promise
  app.projectSettingsOpenAtom.set(true); app.ui.render(); await app.ui.flush()
  const staleRead = app.requests.at(-1)
  app.ui.click('取消'); await app.ui.flush()
  assert.equal(staleRead.signal.aborted, true)
  app.server.read = async () => Response.json({ ...app.state, workspace: { name: 'Fresh assets', path: 'E:/Fresh', exists: true, chosen: true } })
  app.projectSettingsOpenAtom.set(true); app.ui.render(); await app.ui.flush()
  pending.resolve(Response.json({ ...app.state, workspace: { name: 'Stale assets', path: 'E:/Stale', exists: true, chosen: true } })); await app.ui.flush()
  assert.equal(app.ui.nodes().find(node => node.props?.name === 'workspace-name').props.value, 'Fresh assets')
  assert.equal(app.projectSettingsOpenAtom.get(), true)
  assert.equal(app.errors.length, 0)
  assert.equal(app.workspaceWrites().length, 0)
})

test('backend field errors stay visible and do not rename the project', async () => {
  const app = await harness()
  app.server.save = async () => Response.json({ error: '工作区路径必须是绝对路径。' }, { status: 400 })
  app.ui.input('project-name', 'New title'); app.ui.input('workspace-name', 'Assets'); app.ui.input('workspace-path', 'relative/path')
  app.ui.submit(); await app.ui.flush()
  assert.match(app.ui.content(), /工作区路径必须是绝对路径/)
  assert.equal(app.errors.at(-1), '工作区路径必须是绝对路径。')
  assert.equal(app.projectSettingsOpenAtom.get(), true)
  assert.equal(app.document.name, 'Original title')
  assert.deepEqual(app.counts(), { updates: 0, flushes: 0 })
})

test('partial workspace choices fail visibly before any workspace write', async () => {
  const app = await harness()
  app.ui.input('project-name', 'New title'); app.ui.input('workspace-name', 'Assets')
  app.ui.submit(); await app.ui.flush()
  assert.match(app.ui.content(), /工作区名称和绝对目录/)
  assert.equal(app.workspaceWrites().length, 0)
  assert.equal(app.document.name, 'Original title')
  assert.equal(app.projectSettingsOpenAtom.get(), true)
})

test('an existing workspace is read and accepted without altering already-bound sessions', async () => {
  const app = await harness({ workspace: { name: 'Existing assets', path: 'E:/Existing', exists: true, chosen: true } })
  assert.equal(app.ui.nodes().find(node => node.props?.name === 'workspace-name').props.value, 'Existing assets')
  app.ui.input('project-name', 'Renamed project')
  app.ui.submit(); await app.ui.flush()
  assert.deepEqual(app.workspaceWrites().map(request => request.body), [{ project: 'P', name: 'Existing assets', path: 'E:/Existing', create: false }])
  assert.equal(app.document.name, 'Renamed project')
  assert.equal(app.projectSettingsOpenAtom.get(), false)
  assert(app.requests.every(request => request.path.startsWith('/comfyart/workbench/')))
})

test('autosave state errors keep the dialog open until a successful retry', async () => {
  const app = await harness()
  app.saveStateAtom.set({ state: 'error', error: 'Project storage is offline' })
  app.ui.input('project-name', 'Retry title')
  app.ui.submit(); await app.ui.flush()
  assert.equal(app.projectSettingsOpenAtom.get(), true)
  assert.match(app.ui.content(), /Project storage is offline/)
  assert.equal(app.errors.at(-1), 'Project storage is offline')
  app.saveStateAtom.set({ state: 'saved' })
  app.ui.submit(); await app.ui.flush()
  assert.equal(app.projectSettingsOpenAtom.get(), false)
  assert.equal(app.document.name, 'Retry title')
})

test('read errors are visible but title-only save preserves the unknown workspace binding', async () => {
  const app = await harness()
  app.ui.click('取消'); await app.ui.flush()
  app.server.read = async () => Response.json({ error: 'Workspace read failed' }, { status: 503 })
  app.projectSettingsOpenAtom.set(true); app.ui.render(); await app.ui.flush()
  assert.match(app.ui.content(), /Workspace read failed/)
  app.ui.input('project-name', 'Offline title')
  const pending = deferred()
  app.server.flush = () => pending.promise
  app.ui.submit(); await app.ui.flush()
  const retry = app.ui.nodes().find(node => node.type === 'button' && text(node) === '重新读取工作区')
  assert.equal(retry.props.disabled, true, 'retry cannot invalidate an in-progress project save')
  pending.resolve(); await app.ui.flush()
  assert.equal(app.projectSettingsOpenAtom.get(), false)
  assert.equal(app.document.name, 'Offline title')
  assert.equal(app.workspaceWrites().length, 0)
})

test('directory picker fills only the workspace draft and does not save or create', async () => {
  const app = await harness()
  app.ui.click('选择目录'); await app.ui.flush()
  assert.equal(app.requests.filter(r => r.path.startsWith('/comfyart/workbench/directories?')).length,1)
  assert.equal(app.workspaceWrites().length,0)
  app.ui.click('使用此目录'); await app.ui.flush()
  assert.equal(app.ui.nodes().find(n => n.props?.name === 'workspace-path').props.value,'E:/Project')
  assert.equal(app.ui.nodes().find(n => n.props?.name === 'workspace-name').props.value,'Project')
  assert.equal(app.workspaceWrites().length,0)
  assert.equal(app.document.name,'Original title')
  app.ui.click('取消'); await app.ui.flush()
  assert.equal(app.workspaceWrites().length,0)
})

test('directory picker enters children and returns to parent without binding workspace', async () => {
  const app = await harness()
  app.server.directories=async request=>{
    const path=new URL(request.path,'http://local').searchParams.get('path')||'E:/Project'
    return Response.json({path,parent:path==='E:/Project'?'E:/':'E:/Project',roots:[{name:'E:',path:'E:/'}],directories:path==='E:/Project'?[{name:'素材',path:'E:/Project/素材'}]:[],has_more:false,next_offset:null})
  }
  app.ui.click('选择目录');await app.ui.flush()
  app.ui.nodes().find(n=>n.props?.['data-directory-path']==='E:/Project/素材').props.onClick();app.ui.render();await app.ui.flush()
  assert.match(app.ui.content(),/E:\/Project\/素材/)
  app.ui.nodes().find(n=>n.props?.['aria-label']==='返回上级目录').props.onClick();app.ui.render();await app.ui.flush()
  assert.equal(app.requests.filter(r=>r.path.startsWith('/comfyart/workbench/directories?')).length,3)
  app.ui.click('使用此目录');await app.ui.flush()
  assert.equal(app.ui.nodes().find(n=>n.props?.name==='workspace-path').props.value,'E:/Project')
  assert.equal(app.workspaceWrites().length,0)
})

test('cancelling a directory read ignores its late result and keeps the original path', async () => {
  const app=await harness()
  let finish
  app.server.directories=()=>new Promise(resolve=>{finish=resolve})
  app.ui.click('选择目录');await app.ui.flush()
  app.ui.click('取消选择');await app.ui.flush()
  finish(Response.json({path:'E:/Late',parent:'E:/',roots:[],directories:[],has_more:false,next_offset:null}));await app.ui.flush()
  assert.equal(app.ui.nodes().find(n=>n.props?.name==='workspace-path').props.value,'')
  assert(!app.ui.content().includes('E:/Late'))
  assert.equal(app.workspaceWrites().length,0)
})

test('directory read errors stay visible and cannot select a stale folder', async () => {
  const app=await harness()
  app.server.directories=async()=>Response.json({error:'directory denied'},{status:403})
  app.ui.click('选择目录');await app.ui.flush()
  assert.match(app.ui.content(),/directory denied/)
  assert.equal(app.ui.nodes().find(n=>n.type==='button'&&text(n)==='使用此目录').props.disabled,true)
  app.ui.click('取消选择');await app.ui.flush()
  assert.equal(app.workspaceWrites().length,0)
})

test('typing a new browse address cannot choose the stale directory until navigation completes', async () => {
  const app=await harness()
  app.ui.click('选择目录');await app.ui.flush()
  const address=app.ui.nodes().find(n=>n.type==='input'&&n.props['aria-label']==='浏览目录路径')
  address.props.onChange({target:{value:'E:/Different'}});app.ui.render()
  assert.equal(app.ui.nodes().find(n=>n.type==='button'&&text(n)==='使用此目录').props.disabled,true)
  app.ui.click('取消选择');await app.ui.flush()
  assert.equal(app.ui.nodes().find(n=>n.props?.name==='workspace-path').props.value,'')
})

test('directory pagination retains earlier folder choices without creating or saving anything', async () => {
  const app=await harness()
  app.server.directories=async request=>{
    const offset=Number(new URL(request.path,'http://local').searchParams.get('offset'))
    return Response.json({path:'E:/Project',parent:'E:/',roots:[{name:'E:',path:'E:/'}],directories:offset?[{name:'Second',path:'E:/Project/Second'}]:[{name:'First',path:'E:/Project/First'}],has_more:offset===0,next_offset:offset===0?100:null})
  }
  app.ui.click('选择目录');await app.ui.flush()
  app.ui.click('显示更多目录');await app.ui.flush()
  assert(app.ui.nodes().some(n=>n.props?.['data-directory-path']==='E:/Project/First'))
  assert(app.ui.nodes().some(n=>n.props?.['data-directory-path']==='E:/Project/Second'))
  assert.equal(app.requests.filter(r=>r.path.includes('/directories?')).at(-1).path.includes('offset=100'),true)
  assert.equal(app.workspaceWrites().length,0)
})
