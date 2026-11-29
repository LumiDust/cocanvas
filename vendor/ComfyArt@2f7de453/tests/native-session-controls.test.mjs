import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { transformWithOxc } from 'vite'

const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node?.props?.children ?? '')
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }

// Host adapter at the public render/event seam, matching the existing UI tests.
async function harness({ busy = false, archived = false, sync = null, session = 'session_0123456789_abcdefghijklmnop', readSession, open } = {}) {
  let props = { chat: { id: 'chat/A', project: 'project-A', busy, archived } }
  let hooks = [], cursor = 0, dirty = false, root, effects = []
  const calls = [], listeners = new Map()
  const react = {
    useState(initial) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial
      return [hooks[index], value => { hooks[index] = typeof value === 'function' ? value(hooks[index]) : value; dirty = true }]
    },
    useRef(initial) { const index = cursor++; return hooks[index] ?? (hooks[index] = { current: initial }) },
    useId() { const index = cursor++; return hooks[index] ?? (hooks[index] = 'session-details-' + index) },
    useEffect(effect, deps) {
      const index = cursor++, previous = hooks[index]
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
        hooks[index] = { deps, cleanup: previous?.cleanup }
        effects.push(() => { previous?.cleanup?.(); hooks[index].cleanup = effect() })
      }
    },
  }
  const api = async (path, init = {}) => {
    const call = { path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined, signal: init.signal }
    calls.push(call)
    return readSession && call.method === 'GET' ? readSession(call) : Response.json(call.method === 'POST' ? { archived: call.body.archived } : { session_id: session })
  }
  const jsx = (type, props, key) => ({ type, props, key })
  const modules = {
    react,
    tldraw: { useValue: () => sync },
    '../comfy': { api },
    '../bot': { dshSyncAtom: {}, openChat: async id => { calls.push({ action: 'openChat', id }); await open?.(id) }, loadChats: async () => { calls.push({ action: 'loadChats' }) } },
    './icons': { Icons: { restore: '↻', chevron: '⌄', more: '…' } },
    './NativeSessionControls.css': {},
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
  }
  const context = vm.createContext({ console, AbortController, encodeURIComponent, window: { addEventListener: (name, listener) => listeners.set(name, listener), removeEventListener: (name, listener) => { if (listeners.get(name) === listener) listeners.delete(name) } } })
  const source = await readFile(new URL('../src/ui/NativeSessionControls.tsx', import.meta.url), 'utf8')
  const compiled = await transformWithOxc(source, 'NativeSessionControls.tsx', { jsx: { runtime: 'automatic' } })
  const module = new vm.SourceTextModule(compiled.code, { context })
  await module.link(name => {
    assert(modules[name], 'known host module ' + name)
    return new vm.SyntheticModule(Object.keys(modules[name]), function () { for (const [key, value] of Object.entries(modules[name])) this.setExport(key, value) }, { context })
  })
  await module.evaluate()
  function render(next) {
    if (next) props = { chat: { ...props.chat, ...next } }
    for (let round = 0; round < 20; round++) {
      cursor = 0; effects = []; dirty = false
      root = module.namespace.NativeSessionControls(props)
      effects.forEach(effect => effect())
      if (!dirty) return
    }
    throw new Error('render did not settle')
  }
  function nodes() {
    const found = []
    function visit(node) { if (Array.isArray(node)) node.forEach(visit); else if (node && typeof node === 'object') { found.push(node); visit(node.props?.children) } }
    visit(root); return found
  }
  const app = {
    calls, render, nodes, content: () => text(root),
    async flush() { for (let i = 0; i < 3; i++) { await new Promise(done => setImmediate(done)); render() } },
    button(label) { const button = nodes().find(node => node.type === 'button' && (node.props['aria-label'] === label || text(node) === label)); assert(button, 'button ' + label); return button },
    click(label) { const button = app.button(label); assert(!button.props.disabled, 'enabled ' + label); button.props.onClick(); render() },
    focus() { listeners.get('focus')?.(); render() },
  }
  render(); await app.flush()
  return app
}

test('history capability is a quiet Chinese notice; raw reason and full ID require explicit details', async () => {
  const raw = 'history_unavailable: optional bridge capability missing\n at nativeHistory (protocol.ts:42)'
  const app = await harness({ busy: true, sync: { source: 'dsh-native-text', error: raw } })
  assert.match(app.content(), /历史记录待同步/)
  assert.match(app.content(), /对话中/)
  assert.doesNotMatch(app.content(), /history_unavailable|protocol.ts|session_0123456789_abcdefghijklmnop/)
  assert.equal(app.calls.filter(call => call.method === 'POST' || call.action).length, 0, 'display never restores, archives or reloads the chat')
  const toggle = app.nodes().find(node => node.type === 'button' && node.props['aria-expanded'] === false)
  assert(toggle, 'keyboard-accessible details toggle')
  toggle.props.onClick(); app.render()
  assert.equal(app.nodes().find(node => node.type === 'button' && node.props['aria-expanded'] === true)?.props['aria-controls'], app.nodes().find(node => node.props?.id)?.props.id)
  assert.match(app.content(), /history_unavailable: optional bridge capability missing/)
  assert(app.nodes().some(node => node.type === 'code' && node.props.title === 'session_0123456789_abcdefghijklmnop'), 'abbreviated session ID keeps the complete accessible identifier')
  assert.match(app.content(), /session_…klmnop/)
  assert(app.nodes().some(node => node.type === 'pre' && text(node) === raw), 'original reason is retained verbatim')
})

test('busy conversation locks sync, archive and focus reload even for a queued button event', async () => {
  const app = await harness({ busy: true })
  const sync = app.button('同步 DSH 记录'), archive = app.button('归档会话')
  assert.equal(sync.props.disabled, true)
  assert.equal(archive.props.disabled, true)
  sync.props.onClick(); archive.props.onClick(); app.focus()
  await app.flush()
  assert.equal(app.calls.filter(call => call.method === 'POST' || call.action).length, 0)
})

test('unknown technical errors stay out of default text and never advertise readiness', async () => {
  const raw = 'ProtocolFault: unexpected native payload at bridge.js:18'
  const app = await harness({ readSession: async () => Response.json({ error: raw }, { status: 502 }) })
  assert.match(app.content(), /同步暂未完成/)
  assert.doesNotMatch(app.content(), /ProtocolFault|bridge.js|已就绪|已同步/)
  app.click('展开会话详情')
  assert(app.nodes().some(node => node.type === 'pre' && text(node) === raw))
  app.click('收起会话详情')
  assert.doesNotMatch(app.content(), /ProtocolFault|bridge.js/)
})

test('sync and explicit archive or restore retain the existing project chat actions', async () => {
  const app = await harness({ archived: true })
  assert.match(app.content(), /已归档/)
  assert.equal(app.calls.filter(call => call.method === 'POST' || call.action).length, 0, 'mount does not auto restore')
  app.click('同步 DSH 记录'); await app.flush()
  assert.deepEqual(app.calls.filter(call => call.action), [{ action: 'openChat', id: 'chat/A' }, { action: 'loadChats' }])
  assert.equal(app.calls.filter(call => call.method === 'POST').length, 0, 'sync never changes archive state')
  app.click('恢复会话'); await app.flush()
  app.render({ archived: false })
  app.click('归档会话'); await app.flush()
  assert.deepEqual(app.calls.filter(call => call.method === 'POST').map(call => ({ path: call.path, body: call.body })), [
    { path: '/comfyart/bot/chats/chat%2FA/archive', body: { archived: false } },
    { path: '/comfyart/bot/chats/chat%2FA/archive', body: { archived: true } },
  ])
  assert(app.calls.filter(call => call.path).every(call => /^\/comfyart\/bot\/chats\/chat%2FA\/(session|archive)$/.test(call.path)), 'no creation, model send, or cross-project request')
})

test('pending synchronization disables both mutations and repeat button events', async () => {
  const pending = deferred()
  const app = await harness({ open: () => pending.promise })
  app.click('同步 DSH 记录')
  assert.equal(app.button('同步 DSH 记录').props.disabled, true)
  assert.equal(app.button('归档会话').props.disabled, true)
  app.button('归档会话').props.onClick(); app.render()
  assert.equal(app.calls.filter(call => call.method === 'POST').length, 0)
  pending.resolve(); await app.flush()
  assert.equal(app.button('同步 DSH 记录').props.disabled, false)
  assert.equal(app.button('归档会话').props.disabled, false)
})

test('changing chats releases the old pending state and ignores its late failure', async () => {
  const pending = deferred()
  const app = await harness({ open: async () => { await pending.promise; throw new Error('stale old-chat failure') } })
  app.click('同步 DSH 记录')
  app.render({ id: 'chat/B' }); await app.flush()
  assert.equal(app.button('同步 DSH 记录').props.disabled, false, 'new chat is not locked by the old operation')
  pending.resolve(); await app.flush()
  assert.doesNotMatch(app.content(), /同步暂未完成|stale old-chat failure/)
  assert.equal(app.calls.filter(call => call.action === 'loadChats').length, 0, 'stale completion does not reload the new chat list')
})
