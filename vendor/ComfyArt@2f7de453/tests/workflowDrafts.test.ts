import assert from 'node:assert/strict'
import test from 'node:test'

import { createWorkflowDraftUserdataStorage, createWorkflowDraftRepository, type WorkflowDraftStorage, type WorkflowDraftDependencies } from '../src/workflowDrafts.ts'

const sourceGraph = () => ({
  text: { class_type: 'Text', inputs: { text: 'a quiet lake' }, _meta: { title: '@prompt' } },
  size: { class_type: 'Latent', inputs: { width: 1024, height: 1024 }, _meta: { title: '@size' } },
  save: { class_type: 'Save', inputs: { text: ['text', 0], latent: ['size', 0] }, _meta: { title: '@save' } },
})

function memoryStorage() {
  const files = new Map<string, unknown>([['comfyart/workflows/generate/source.json', sourceGraph()]])
  const writes: string[] = []
  const storage: WorkflowDraftStorage = {
    async listUserFiles(dir) { return [...files.keys()].filter((p) => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/')).map((p) => p.slice(dir.length + 1)) },
    async readUserJson(path, fallback) { return structuredClone(files.has(path) ? files.get(path) : fallback) as typeof fallback },
    async writeUserJson(path, data) { writes.push(path); files.set(path, structuredClone(data)) },
    async writeUserText(path, body) { writes.push(path); files.set(path, JSON.parse(body)) },
  }
  return { storage, files, writes }
}

const inventory = {
  Text: { input: { required: { text: ['STRING'] } }, output: ['CONDITIONING'] },
  Latent: { input: { required: { width: ['INT'], height: ['INT'] } }, output: ['LATENT'] },
  Save: { input: { required: { text: ['CONDITIONING'], latent: ['LATENT'] } }, output: [] },
}

function setup(overrides: Partial<WorkflowDraftDependencies> = {}) {
  const memory = memoryStorage()
  let next = 0
  const deps: WorkflowDraftDependencies = {
    storage: memory.storage,
    checkWorkflow: (graph) => ({ markers: Object.fromEntries(Object.entries(graph).flatMap(([id, n]) => (n._meta?.title ?? '').split(/\s+/).filter((t) => t.startsWith('@')).map((t) => [t.slice(1), id]))), errors: [], warnings: [] }),
    inventory: async () => structuredClone(inventory),
    validateScope: ({ projectId, targetId }) => projectId === 'project-a' && targetId === 'shape:card-a',
    newId: () => `wd-test-${++next}`,
    now: () => new Date('2026-11-28T12:00:00.000Z'),
    ...overrides,
  }
  return { ...memory, deps, repo: createWorkflowDraftRepository(deps) }
}

const proposal = (workflow: unknown = sourceGraph()) => ({ feature: 'generate' as const, file: 'source.json', name: 'Lake study', workflow, targetId: 'shape:card-a', projectId: 'project-a' })

test('autogrow reads minimum from the nested template and never drops a positive minimum', async () => {
  for (const min of [0, 1]) {
    const { repo } = setup({ inventory: async () => ({ ...inventory, Save: { ...inventory.Save, input: { required: { ...inventory.Save.input.required, images: ['COMFY_AUTOGROW_V3', { template: { min, input: { required: { image: ['IMAGE', {}] } } } }] } } } }) })
    const draft = await repo.proposeWorkflowDraft(proposal())
    assert.equal(draft.review.errors.some(e => e.code === 'input_required' && e.input === 'images'), min > 0)
  }
})

test('propose persists pending review with node/input diff while preserving source and global slot', async () => {
  const { repo, storage, deps, files, writes } = setup()
  files.set('comfyart/workflow-config.json', { generate: 'source.json' })
  const changed = sourceGraph()
  changed.text.inputs.text = 'sunset on the lake'
  changed.size.inputs.width = 1536
  const draft = await repo.proposeWorkflowDraft(proposal(changed))
  assert.equal(draft.status, 'pending')
  assert.equal(draft.projectId, 'project-a')
  assert.equal(draft.targetId, 'shape:card-a')
  assert.equal(draft.review.valid, true)
  assert.deepEqual(draft.review.changes.filter((c) => c.kind === 'input-changed').map((c) => [c.nodeId, c.input]), [['size', 'width'], ['text', 'text']])
  assert.match(draft.review.humanReadable, /1024.*1536/)
  assert.match(draft.review.humanReadable, /sunset on the lake/)
  assert.deepEqual(files.get('comfyart/workflows/generate/source.json'), sourceGraph())
  assert.deepEqual(files.get('comfyart/workflow-config.json'), { generate: 'source.json' })
  assert.deepEqual(writes, ['comfyart/workflow-drafts/project-a/wd-test-1.json'])
  const reopened = createWorkflowDraftRepository({ ...deps, storage })
  assert.deepEqual(await reopened.readWorkflowDraft(draft.id, 'project-a'), draft)
})

test('review rejects linked prompt fallback into negative_prompt or ref_image_size despite a permissive legacy checker', async () => {
  const { repo } = setup()
  for (const fallback of ['negative_prompt', 'ref_image_size']) {
    const workflow = sourceGraph() as Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: { title: string } }>
    workflow.upstream = { class_type: 'Text', inputs: { text: 'linked positive' } }
    workflow.text.inputs = { prompt: ['upstream', 0], [fallback]: 'must stay untouched' }
    const draft = await repo.proposeWorkflowDraft(proposal(workflow))
    assert.equal(draft.review.valid, false)
    assert.ok(draft.review.errors.some((e) => e.code === 'marker_linked_input' && e.nodeId === 'text' && e.input === 'prompt'))
    assert.match(draft.review.humanReadable, /@prompt/)
  }
  const unsafe = sourceGraph()
  unsafe.text.inputs = { negative_prompt: 'negative only' } as unknown as typeof unsafe.text.inputs
  assert.ok((await repo.proposeWorkflowDraft(proposal(unsafe))).review.errors.some((e) => e.code === 'marker_unsafe_input'))
})

test('review reports malformed links, dangling nodes, cycles, type/slot errors, and unknown classes', async () => {
  const cases: [string, (g: ReturnType<typeof sourceGraph>) => void][] = [
    ['link_missing_node', (g) => { g.save.inputs.text = ['missing', 0] }],
    ['invalid_link', (g) => { g.save.inputs.text = ['text', -1] }],
    ['link_output_slot', (g) => { g.save.inputs.text = ['text', 9] }],
    ['link_type_mismatch', (g) => { g.save.inputs.text = ['size', 0] }],
    ['graph_cycle', (g) => { g.text.inputs.text = ['save', 0] as unknown as string }],
    ['unknown_class', (g) => { g.text.class_type = 'NotInstalled' }],
    ['input_type', (g) => { g.size.inputs.width = 'wide' as unknown as number }],
  ]
  for (const [code, change] of cases) {
    const { repo } = setup()
    const graph = sourceGraph(); change(graph)
    const draft = await repo.proposeWorkflowDraft(proposal(graph))
    assert.equal(draft.review.valid, false, code)
    assert.ok(draft.review.errors.some((e) => e.code === code), `${code}: ${JSON.stringify(draft.review.errors)}`)
    assert.match(draft.review.humanReadable, new RegExp(code))
  }
})

test('node replacement is a reviewed add/remove and inventory receives only selected classes', async () => {
  const requested: string[][] = []
  const { repo } = setup({ inventory: async (classes) => { requested.push(classes); return inventory } })
  const graph = sourceGraph() as Record<string, ReturnType<typeof sourceGraph>['size'] | ReturnType<typeof sourceGraph>['save'] | ReturnType<typeof sourceGraph>['text']>
  graph.newSize = graph.size; delete graph.size
  ;(graph.save.inputs as Record<string, unknown>).latent = ['newSize', 0]
  const draft = await repo.proposeWorkflowDraft(proposal(graph))
  assert.equal(draft.review.valid, true)
  assert.deepEqual(draft.review.summary, { nodesAdded: 1, nodesRemoved: 1, nodesChanged: 1, inputsChanged: 1 })
  assert.deepEqual(requested, [['Latent', 'Save', 'Text']])
})

test('apply requires explicit confirmation, saves a fresh version, returns card binding and persists applied idempotently', async () => {
  const { repo, files, writes, deps } = setup()
  files.set('comfyart/workflow-config.json', { generate: 'source.json' })
  files.set('comfyart/workflows/generate/source-v2.json', { existing: true })
  const changed = sourceGraph(); changed.text.inputs.text = 'dawn'
  const draft = await repo.proposeWorkflowDraft({ ...proposal(changed), name: 'source' })
  await assert.rejects(() => repo.applyWorkflowDraft(draft.id, 'project-a'), { code: 'confirmation_required' })
  assert.equal(writes.filter((p) => p.startsWith('comfyart/workflows/')).length, 0)
  const result = await repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true })
  assert.deepEqual(result, { feature: 'generate', file: 'source-v3.json', modelId: 'custom:generate:source-v3.json' })
  assert.deepEqual(files.get('comfyart/workflows/generate/source-v3.json'), changed)
  assert.deepEqual(files.get('comfyart/workflows/generate/source.json'), sourceGraph())
  assert.deepEqual(files.get('comfyart/workflow-config.json'), { generate: 'source.json' })
  const reopened = createWorkflowDraftRepository(deps)
  const stored = await reopened.readWorkflowDraft(draft.id, 'project-a')
  assert.equal(stored.status, 'applied')
  assert.deepEqual(stored.result, result)
  assert.deepEqual(await reopened.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true }), result)
  assert.deepEqual(writes.filter((p) => p.startsWith('comfyart/workflows/')), ['comfyart/workflows/generate/source-v3.json'])
})

test('list restores project proposals and discard is durable, idempotent, and blocks apply', async () => {
  const { repo, files, deps, writes } = setup()
  const draft = await repo.proposeWorkflowDraft(proposal())
  const other = createWorkflowDraftRepository(deps)
  assert.deepEqual((await other.listWorkflowDrafts('project-a')).map((d) => d.id), [draft.id])
  const discarded = await other.discardWorkflowDraft(draft.id, 'project-a')
  assert.equal(discarded.status, 'discarded')
  assert.equal((await repo.readWorkflowDraft(draft.id, 'project-a')).status, 'discarded')
  assert.deepEqual(await repo.discardWorkflowDraft(draft.id, 'project-a'), discarded)
  await assert.rejects(() => repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true }), { code: 'draft_discarded' })
  assert.deepEqual(files.get('comfyart/workflows/generate/source.json'), sourceGraph())
  assert.equal(writes.filter((p) => p.startsWith('comfyart/workflows/')).length, 0)
})

test('source hashes reject stale proposals and pending applies, including edits during inventory review', async () => {
  const { repo, files, writes } = setup()
  const source = await repo.readWorkflowSource({ feature: 'generate', file: 'source.json' })
  const draft = await repo.proposeWorkflowDraft({ ...proposal(), sourceHash: source.sourceHash })
  const concurrent = sourceGraph(); concurrent.size.inputs.width = 2048
  files.set('comfyart/workflows/generate/source.json', concurrent)
  await assert.rejects(() => repo.proposeWorkflowDraft({ ...proposal(), sourceHash: source.sourceHash }), { code: 'source_changed' })
  await assert.rejects(() => repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true }), { code: 'source_changed' })
  assert.equal((await repo.readWorkflowDraft(draft.id, 'project-a')).status, 'pending')
  assert.equal(writes.filter((p) => p.startsWith('comfyart/workflows/')).length, 0)
  const during = setup()
  const second = await during.repo.proposeWorkflowDraft(proposal())
  during.deps.inventory = async () => { during.files.set('comfyart/workflows/generate/source.json', concurrent); return inventory }
  await assert.rejects(() => during.repo.applyWorkflowDraft(second.id, 'project-a', { confirmed: true }), { code: 'source_changed' })
  assert.equal(during.writes.filter((p) => p.startsWith('comfyart/workflows/')).length, 0)
})

test('target and project changes block proposing, reading, applying and listing outside the current scope', async () => {
  const { repo, deps, writes } = setup()
  await assert.rejects(() => repo.proposeWorkflowDraft({ ...proposal(), targetId: 'shape:other' }), { code: 'scope_mismatch' })
  await assert.rejects(() => repo.proposeWorkflowDraft({ ...proposal(), projectId: 'project-b' }), { code: 'scope_mismatch' })
  assert.equal(writes.length, 0)
  const draft = await repo.proposeWorkflowDraft(proposal())
  await assert.rejects(() => repo.readWorkflowDraft(draft.id, 'project-b'), { code: 'draft_missing' })
  deps.validateScope = () => false
  await assert.rejects(() => repo.readWorkflowDraft(draft.id, 'project-a'), { code: 'scope_mismatch' })
  await assert.rejects(() => repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true }), { code: 'scope_mismatch' })
  assert.deepEqual(await repo.listWorkflowDrafts('project-a'), [])
  assert.equal(writes.filter((p) => p.startsWith('comfyart/workflows/')).length, 0)
})

test('features and basenames are runtime checked and model IDs percent-encode only the file', async () => {
  const { repo, files, writes } = setup()
  for (const file of ['../source.json', 'sub/source.json', 'sub\\source.json', '%2e%2e%2fsource.json', 'C:source.json', '.', 'source.json ', 'NUL.json']) {
    await assert.rejects(() => repo.readWorkflowSource({ feature: 'generate', file }), { code: 'invalid_file' })
  }
  await assert.rejects(() => repo.readWorkflowSource({ feature: '../generate' as 'generate', file: 'source.json' }), { code: 'invalid_feature' })
  await assert.rejects(() => repo.proposeWorkflowDraft({ ...proposal(), name: '../escape' }), { code: 'invalid_file' })
  await assert.rejects(() => repo.readWorkflowDraft('../escape', 'project-a'), { code: 'invalid_draft_id' })
  await assert.rejects(() => repo.listWorkflowDrafts('../escape'), { code: 'invalid_scope' })
  files.set('comfyart/workflows/generate/湖 light.json', sourceGraph())
  assert.equal((await repo.readWorkflowSource({ feature: 'generate', file: '湖 light.json' })).modelId, 'custom:generate:%E6%B9%96%20light.json')
  assert.equal(writes.length, 0)
})

test('concurrent applies serialize version selection and an atomic-create conflict never overwrites its winner', async () => {
  const { repo, files, storage, writes } = setup()
  let raced = false
  storage.createUserText = async (path, body) => {
    if (!raced) { raced = true; files.set(path, { external: 'winner' }); return false }
    if (files.has(path)) return false
    writes.push(path); files.set(path, JSON.parse(body)); return true
  }
  const a = await repo.proposeWorkflowDraft(proposal())
  const b = await repo.proposeWorkflowDraft(proposal())
  const results = await Promise.all([repo.applyWorkflowDraft(a.id, 'project-a', { confirmed: true }), repo.applyWorkflowDraft(b.id, 'project-a', { confirmed: true })])
  assert.deepEqual(results.map((r) => r.file), ['Lake study-v2.json', 'Lake study-v3.json'])
  assert.deepEqual(files.get('comfyart/workflows/generate/Lake study.json'), { external: 'winner' })
  assert.deepEqual(writes.filter((p) => p.startsWith('comfyart/workflows/')), ['comfyart/workflows/generate/Lake study-v2.json', 'comfyart/workflows/generate/Lake study-v3.json'])
})

test('a failed final status write recovers the existing reviewed copy without creating another file', async () => {
  const { repo, storage, files, writes, deps } = setup()
  const draft = await repo.proposeWorkflowDraft(proposal())
  const save = storage.writeUserJson
  let fail = true
  storage.writeUserJson = async (path, data) => {
    if (fail && (data as { status?: string }).status === 'applied') { fail = false; throw new Error('status disk full') }
    await save(path, data)
  }
  await assert.rejects(() => repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true }), /status disk full/)
  assert.equal((await repo.readWorkflowDraft(draft.id, 'project-a')).status, 'pending')
  const other = createWorkflowDraftRepository(deps)
  const result = await other.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true })
  assert.equal(result.file, 'Lake study.json')
  assert.equal((await other.readWorkflowDraft(draft.id, 'project-a')).status, 'applied')
  assert.deepEqual(files.get('comfyart/workflows/generate/Lake study.json'), sourceGraph())
  assert.deepEqual(writes.filter((p) => p.startsWith('comfyart/workflows/')), ['comfyart/workflows/generate/Lake study.json'])
})

test('apply revalidates current inventory and stored proposal integrity before creating files', async () => {
  const { repo, deps, files, writes } = setup()
  const draft = await repo.proposeWorkflowDraft(proposal())
  deps.inventory = async () => ({})
  await assert.rejects(() => repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true }), { code: 'validation_failed' })
  assert.equal((await repo.readWorkflowDraft(draft.id, 'project-a')).review.valid, false)
  deps.inventory = async () => inventory
  const path = 'comfyart/workflow-drafts/project-a/wd-test-1.json'
  const stored = structuredClone(files.get(path)) as { workflow: ReturnType<typeof sourceGraph> }
  stored.workflow.text.inputs.text = 'changed after review'
  files.set(path, stored)
  await assert.rejects(() => repo.readWorkflowDraft(draft.id, 'project-a'), { code: 'draft_corrupt' })
  await assert.rejects(() => repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true }), { code: 'draft_corrupt' })
  assert.equal(writes.filter((p) => p.startsWith('comfyart/workflows/')).length, 0)
})

test('userdata adapter uses overwrite=false, retries HTTP 409, and keeps HTTP failures pending', async () => {
  const memory = setup()
  const requests: { path: string; init?: RequestInit }[] = []
  let status = 409
  const storage = createWorkflowDraftUserdataStorage({
    ...memory.storage,
    async api(path, init) {
      requests.push({ path, init })
      if (status !== 200) { const current = status; status = 200; return new Response('', { status: current }) }
      const file = decodeURIComponent(path.slice('/userdata/'.length).split('?')[0])
      if (memory.files.has(file)) return new Response('', { status: 409 })
      memory.files.set(file, JSON.parse(String(init?.body)))
      return new Response(JSON.stringify(file), { status: 200 })
    },
  })
  const repo = createWorkflowDraftRepository({ ...memory.deps, storage })
  const draft = await repo.proposeWorkflowDraft(proposal())
  const result = await repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true })
  assert.equal(result.file, 'Lake study.json')
  assert.equal(requests.length, 2)
  assert.ok(requests.every(({ path, init }) => path.includes('?overwrite=false&full_info=false') && init?.method === 'POST'))
  const other = await repo.proposeWorkflowDraft({ ...proposal(), name: 'second' })
  status = 400
  await assert.rejects(() => repo.applyWorkflowDraft(other.id, 'project-a', { confirmed: true }), { code: 'storage_create_failed' })
  assert.equal((await repo.readWorkflowDraft(other.id, 'project-a')).status, 'pending')
  assert.equal(memory.files.has('comfyart/workflows/generate/second.json'), false)
})

test('browser factory uses the real marker checker, selected-class HTTP inventory, URL project scope, and userdata helpers', async (context) => {
  const bundler = await import('rolldown').catch(() => null)
  if (!bundler) { context.skip('Optional installed Vite bundler is absent; pure repository tests remain available'); return }
  const build = await bundler.rolldown({ input: new URL('../src/workflowDrafts.ts', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), platform: 'browser' })
  let code: string
  try {
    const { output } = await build.generate({ format: 'esm', codeSplitting: false })
    const chunk = output.find((item) => item.type === 'chunk')
    assert.ok(chunk); code = chunk.code
  } finally { await build.close() }
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`) as typeof import('../src/workflowDrafts.ts')
  const { files, storage } = memoryStorage()
  const requests: string[] = []
  const originalFetch = globalThis.fetch
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const location = { href: 'http://fixture/comfyart/?project=project-a' }
  Object.defineProperty(globalThis, 'location', { configurable: true, value: location })
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://fixture')
    requests.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`)
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 })
    if (url.pathname.startsWith('/api/object_info/')) {
      const name = decodeURIComponent(url.pathname.slice('/api/object_info/'.length))
      return json(name in inventory ? { [name]: inventory[name as keyof typeof inventory] } : {})
    }
    if (url.pathname === '/api/userdata') return json(await storage.listUserFiles(url.searchParams.get('dir') ?? ''))
    const readPrefix = '/api/comfyart/userdata/', writePrefix = '/api/userdata/'
    if (url.pathname.startsWith(readPrefix)) { const path = decodeURIComponent(url.pathname.slice(readPrefix.length)); return files.has(path) ? json(files.get(path)) : new Response(null, { status: 204 }) }
    if (url.pathname.startsWith(writePrefix) && init?.method === 'POST') {
      const path = decodeURIComponent(url.pathname.slice(writePrefix.length))
      if (url.searchParams.get('overwrite') === 'false' && files.has(path)) return new Response(null, { status: 409 })
      files.set(path, JSON.parse(String(init.body))); return json(path)
    }
    throw new Error(`Unexpected HTTP operation: ${requests.at(-1)}`)
  }
  try {
    const repo = await runtime.createBrowserWorkflowDraftRepository({ validateScope: ({ targetId }) => targetId === 'shape:card-a' })
    const graph = sourceGraph(); graph.text.inputs.text = 'real adapter proposal'
    const source = await repo.readWorkflowSource({ feature: 'generate', file: 'source.json' })
    const draft = await repo.proposeWorkflowDraft({ ...proposal(graph), sourceHash: source.sourceHash })
    assert.equal(draft.review.valid, true, draft.review.humanReadable)
    const applied = await repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true })
    assert.equal(applied.file, 'Lake study.json')
    assert.deepEqual(files.get('comfyart/workflows/generate/Lake study.json'), graph)
    assert.deepEqual(files.get('comfyart/workflows/generate/source.json'), sourceGraph())
    const lookup = requests.filter((r) => r.startsWith('GET /api/object_info/'))
    assert.equal(lookup.length, 6)
    assert.ok(lookup.every((r) => /object_info\/(Latent|Save|Text)$/.test(r)))
    assert.ok(requests.some((r) => r.startsWith('POST /api/userdata/') && r.includes('overwrite=false')))
    assert.equal(requests.some((r) => r.includes('workflow-config') || r.includes('/prompt')), false)
    location.href = 'http://fixture/comfyart/?project=project-b'
    await assert.rejects(() => repo.readWorkflowDraft(draft.id, 'project-a'), { code: 'scope_mismatch' })
  } finally {
    globalThis.fetch = originalFetch
    if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation)
    else Reflect.deleteProperty(globalThis, 'location')
  }
})

test('corrupt persisted record fields fail as structured errors before sorting or applying', async () => {
  const { repo, files } = setup()
  const draft = await repo.proposeWorkflowDraft(proposal())
  const path = 'comfyart/workflow-drafts/project-a/wd-test-1.json'
  const valid = structuredClone(files.get(path)) as Record<string, unknown>
  for (const patch of [{ createdAt: null }, { workflowHash: 'wrong' }, { review: { errors: [], changes: [] } }, { workflow: undefined }]) {
    files.set(path, { ...valid, ...patch })
    await assert.rejects(() => repo.readWorkflowDraft(draft.id, 'project-a'), { code: 'draft_corrupt' })
  }
})

test('an already-applied copy is hash-checked before its binding is reused', async () => {
  const { repo, files } = setup()
  const draft = await repo.proposeWorkflowDraft(proposal())
  const binding = await repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true })
  const changed = sourceGraph(); changed.text.inputs.text = 'external post-apply edit'
  files.set(`comfyart/workflows/generate/${binding.file}`, changed)
  await assert.rejects(() => repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true }), { code: 'copy_verification_failed' })
})

test('injected feature restrictions can narrow but never expand the CustomAction path whitelist', async () => {
  const { repo } = setup({ features: ['../generate'] as unknown as WorkflowDraftDependencies['features'] })
  await assert.rejects(() => repo.readWorkflowSource({ feature: '../generate' as 'generate', file: 'source.json' }), { code: 'invalid_feature' })
})

test('invalid API graphs and unavailable node inventories persist actionable reviews but never apply', async () => {
  for (const workflow of [null, { nodes: [], links: [] }, { broken: { class_type: 'Text', inputs: [] } }]) {
    const { repo, writes } = setup()
    const draft = await repo.proposeWorkflowDraft(proposal(workflow))
    assert.equal(draft.review.valid, false)
    assert.ok(draft.review.errors.some((e) => e.code === 'invalid_graph'))
    assert.match(draft.review.humanReadable, /invalid_graph/)
    await assert.rejects(() => repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true }), { code: 'validation_failed' })
    assert.equal(writes.filter((p) => p.startsWith('comfyart/workflows/')).length, 0)
  }
  const offline = setup({ inventory: async () => { throw new Error('backend offline') } })
  const draft = await offline.repo.proposeWorkflowDraft(proposal())
  assert.ok(draft.review.errors.some((e) => e.code === 'inventory_unavailable' && e.message.includes('backend offline')))
  await assert.rejects(() => offline.repo.applyWorkflowDraft(draft.id, 'project-a', { confirmed: true }), { code: 'validation_failed' })
})

test('source hashing ignores JSON key order while original marker diagnostics remain in the review', async () => {
  const { repo, files, deps } = setup()
  const initial = await repo.readWorkflowSource({ feature: 'generate', file: 'source.json' })
  const reordered = Object.fromEntries(Object.entries(sourceGraph()).reverse().map(([id, node]) => [id, { _meta: node._meta, inputs: Object.fromEntries(Object.entries(node.inputs).reverse()), class_type: node.class_type }]))
  files.set('comfyart/workflows/generate/source.json', reordered)
  assert.equal((await repo.readWorkflowSource({ feature: 'generate', file: 'source.json' })).sourceHash, initial.sourceHash)
  deps.checkWorkflow = () => ({ markers: {}, errors: ['original missing marker error'], warnings: ['original optional marker warning'] })
  const draft = await repo.proposeWorkflowDraft(proposal())
  assert.ok(draft.review.errors.some((e) => e.code === 'marker_check' && e.message === 'original missing marker error'))
  assert.ok(draft.review.warnings.some((e) => e.code === 'marker_warning' && e.message === 'original optional marker warning'))
  assert.equal(draft.review.valid, false)
})

test('read returns a detached saved API graph and a stable content hash without writes', async () => {
  const { storage, files, writes } = memoryStorage()
  const repo = createWorkflowDraftRepository({ storage, checkWorkflow: () => ({ markers: {}, errors: [], warnings: [] }), inventory: async () => ({}), validateScope: () => true })
  const source = await repo.readWorkflowSource({ feature: 'generate', file: 'source.json' })
  assert.deepEqual(source.workflow, sourceGraph())
  assert.match(source.sourceHash, /^sha256:[a-f0-9]{64}$/)
  assert.equal(source.modelId, 'custom:generate:source.json')
  source.workflow.text.inputs.text = 'local edit'
  assert.deepEqual(files.get('comfyart/workflows/generate/source.json'), sourceGraph())
  assert.equal((await repo.readWorkflowSource({ feature: 'generate', file: 'source.json' })).sourceHash, source.sourceHash)
  assert.equal(writes.length, 0)
})
