import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const source = await readFile(new URL('../src/modelInventory.ts', import.meta.url), 'utf8')
const inventory = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source, { mode: 'transform' })).toString('base64'))

const response = (value, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => value })

test('inventory reports both actual folders, normalizes Windows separators and preserves folder identity', async () => {
  const requests = []
  const snapshot = await inventory.readModelInventory(async (path) => {
    requests.push(path)
    return response(path.endsWith('/diffusion_models')
      ? ['family\\anima_aestheticV11.safetensors', 'family/anima_aestheticV11.safetensors', 'qwen_image_2.1_int8_convrot.safetensors']
      : ['anima_aestheticV11.safetensors', 'ChenkinNoob-XL-V0.5.safetensors'])
  })
  assert.deepEqual(requests, ['/models/diffusion_models', '/models/checkpoints'])
  assert.deepEqual(snapshot, { status: 'ready', files: [
    { name: 'family/anima_aestheticV11.safetensors', folder: 'diffusion_models' },
    { name: 'qwen_image_2.1_int8_convrot.safetensors', folder: 'diffusion_models' },
    { name: 'anima_aestheticV11.safetensors', folder: 'checkpoints' },
    { name: 'ChenkinNoob-XL-V0.5.safetensors', folder: 'checkpoints' },
  ] })
})

test('failed or malformed folder reads stay error with only currently verified files', async () => {
  const failures = [
    async () => response([], 503),
    async () => { throw new Error('offline') },
    async () => response({ files: ['unverified.safetensors'] }),
    async () => response(['good.safetensors', null]),
    async () => response(['']),
    async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad JSON') } }),
  ]
  for (const fail of failures) {
    const snapshot = await inventory.readModelInventory(path => path.endsWith('/diffusion_models') ? fail() : Promise.resolve(response(['ChenkinNoob-XL-V0.5.safetensors'])))
    assert.equal(snapshot.status, 'error')
    assert.match(snapshot.error, /diffusion_models/)
    assert.deepEqual(snapshot.files, [{ name: 'ChenkinNoob-XL-V0.5.safetensors', folder: 'checkpoints' }])
  }
  assert.deepEqual(await inventory.readModelInventory(async () => response([])), { status: 'ready', files: [] })
})

test('model matching is separator-aware and leaf-exact without architecture aliases or near-name matches', () => {
  const matches = inventory.modelFileMatches
  assert.equal(matches('qwen_image_2.1_int8_convrot.safetensors', 'Qwen\\qwen_image_2.1_int8_convrot.safetensors'), true)
  assert.equal(matches('Qwen/qwen_image_2.1_int8_convrot.safetensors', 'Qwen\\qwen_image_2.1_int8_convrot.safetensors'), true)
  assert.equal(matches('Qwen/qwen_image_2.1_int8_convrot.safetensors', 'Other/qwen_image_2.1_int8_convrot.safetensors'), false)
  assert.equal(matches('qwen_image_2.1_int8_convrot.safetensors', 'qwen_image_2.1_turbo_int8_convrot.safetensors'), false)
  assert.equal(matches('minimax_h3_fl2va_pruned_int8_convrot.safetensors', 'minimax_h3_ref2va_pruned_int8_convrot.safetensors'), false)
  assert.equal(matches('anima_aestheticV11.safetensors', 'anima_aestheticV11.safetensors.backup'), false)
  assert.equal(matches('anima_aestheticV11.safetensors', 'my_anima_aestheticV11.safetensors'), false)
  assert.equal(matches('', ''), false)
})

const STOCK_DIFFUSION = [
  'DasiwaMinimaxH3_dasiwaHybridV2_int8.safetensors', 'anima_aestheticV11.safetensors', 'illustriousXL_v01.safetensors',
  'minimax_h3_ref2va_pruned_int8_convrot.safetensors', 'qwen_image_2.1_int8_convrot.safetensors',
  'qwen_image_2.1_turbo_int8_convrot.safetensors', 'wan2.1_14B_SCAIL_2_int8_convrot.safetensors',
]
const STOCK_CHECKPOINTS = ['ChenkinNoob-XL-V0.5.safetensors', 'anima_aestheticV11.safetensors', 'illustriousXL_v01.safetensors', 'sam3.1_multiplex_fp16.safetensors']
const QWEN = 'qwen-image-2.1-t2i.api.json'
const MINIMAX = 't2v-minimax-h3.api.json'

async function modelHarness(options = {}) {
  const vm = await import('node:vm')
  const atom = (_name, initial) => { let value = initial; return { get: () => value, set: next => { value = next } } }
  const state = { lists: { diffusion_models: STOCK_DIFFUSION, checkpoints: STOCK_CHECKPOINTS }, failures: [], cloud: false, lan: false, remote: false, paths: {}, prefs: { auto: false, enabled: [QWEN] }, ...options }
  const requests = []
  let catalogLoads = 0
  const mocks = {
    tldraw: { atom },
    './comfy': {
      api: async path => {
        assert(path === '/models/diffusion_models' || path === '/models/checkpoints', 'metadata-only inventory read')
        requests.push(path)
        const folder = path.split('/').at(-1)
        return response(structuredClone(state.lists[folder]), state.failures.includes(folder) ? 503 : 200)
      },
      cloudMode: () => state.cloud, lanMode: () => state.lan, defaultTarget: () => 'local',
      loadModelPaths: async () => { if (state.pathError) throw new Error('paths offline'); return structuredClone(state.paths) },
      readUserJson: async () => structuredClone(state.prefs), writeUserJson: async () => { throw new Error('no writes') },
    },
    './customWorkflows': {
      CUSTOM_GENERATE: 'custom:generate', getWorkflowSelection: () => undefined,
      loadWorkflowCatalog: async () => { catalogLoads++ }, workflowCatalogAtom: atom('', options.entries ?? []), workflowConfigAtom: atom('', {}),
    },
    './workflowSelection': { workflowModelId: (feature, file) => 'custom:' + feature + ':' + encodeURIComponent(file) },
    './i18n': { t: key => key }, './instances': { lanHas: () => state.remote }, './modelInventory': inventory,
  }
  const context = vm.createContext({ console })
  const modelSource = await readFile(new URL('../src/models.ts', import.meta.url), 'utf8')
  const module = new vm.SourceTextModule(stripTypeScriptTypes(modelSource, { mode: 'transform' }), { context })
  await module.link(name => {
    const values = mocks[name]
    assert(values, 'unexpected import ' + name)
    return new vm.SyntheticModule(Object.keys(values), function () { for (const [key, value] of Object.entries(values)) this.setExport(key, value) }, { context })
  })
  await module.evaluate()
  return { models: module.namespace, state, requests, catalogLoads: () => catalogLoads }
}

test('loadModels publishes the actual 7 diffusion and 4 checkpoint files without inventing executable checkpoint workflows', async () => {
  const app = await modelHarness()
  assert.equal(app.models.isInstalled(QWEN), false, 'unloaded local inventory is unknown, not installed')
  await app.models.loadModels()
  const snapshot = app.models.modelInventoryAtom.get()
  assert.equal(snapshot.status, 'ready')
  assert.equal(snapshot.files.filter(file => file.folder === 'diffusion_models').length, 7)
  assert.equal(snapshot.files.filter(file => file.folder === 'checkpoints').length, 4)
  assert.deepEqual(snapshot.files.filter(file => file.folder === 'diffusion_models').map(file => file.name), STOCK_DIFFUSION)
  assert.deepEqual(snapshot.files.filter(file => file.folder === 'checkpoints').map(file => file.name), STOCK_CHECKPOINTS)
  assert.deepEqual(app.requests, ['/models/diffusion_models', '/models/checkpoints'])
  assert.deepEqual([...app.models.installedAtom.get()], [QWEN, 'r2v-minimax-h3.api.json'])
  assert.equal(app.models.isInstalled(MINIMAX), false, 'T2V FL2VA remains unready')
  assert.equal(app.models.isInstalled('r2v-minimax-h3.api.json'), true, 'installed Ref2VA file backs its own reference workflow')
  assert.deepEqual([...app.models.modelOf('r2v-minimax-h3.api.json').files], ['minimax_h3_ref2va_pruned_int8_convrot.safetensors'])
  assert.deepEqual([...app.models.modelOf(MINIMAX).files], ['minimax_h3_fl2va_pruned_int8_convrot.safetensors'], 'reference and T2V workflows are not aliases')
  assert.equal(app.models.modelCandidates(false).some(model => model.id.includes('ChenkinNoob')), false)
  assert.equal(app.models.modelPrefsAtom.get().auto, false)
  assert.deepEqual([...app.models.modelPrefsAtom.get().enabled], [QWEN])
  assert.equal(app.catalogLoads(), 1)
})

test('refresh clears stale installed claims and distinguishes failed reads from verified missing files', async () => {
  const app = await modelHarness()
  await app.models.loadModels()
  app.state.failures = ['diffusion_models', 'checkpoints']
  const refresh = app.models.loadModels()
  assert.equal(app.models.modelInventoryAtom.get().status, 'loading')
  assert.equal(app.models.modelInventoryAtom.get().files.length, 0)
  assert.equal(app.models.isInstalled(QWEN), false)
  await refresh
  const snapshot = app.models.modelInventoryAtom.get()
  assert.equal(snapshot.status, 'error')
  assert.match(snapshot.error, /diffusion_models: HTTP 503/)
  assert.match(snapshot.error, /checkpoints: HTTP 503/)
  assert.equal(snapshot.files.length, 0)
  assert.equal(app.models.installedModels(false).length, 0)
  assert.equal(app.models.modelCandidates(false).find(model => model.id === QWEN).missing.length, 0, 'a failed read is not proof that a file is absent')
  app.state.failures = ['checkpoints']
  await app.models.loadModels()
  assert.equal(app.models.modelInventoryAtom.get().status, 'error')
  assert.equal(app.models.isInstalled(QWEN), true, 'a failed checkpoint query does not erase verified diffusion presence')
  assert(app.models.modelCandidates(true).find(model => model.id === MINIMAX).missing.includes('minimax_h3_fl2va_pruned_int8_convrot.safetensors'))
})

test('stock subfolders and approved model paths remain usable without treating checkpoints or empty mappings as diffusion models', async () => {
  const app = await modelHarness({ lists: { diffusion_models: ['Qwen\\qwen_image_2.1_int8_convrot.safetensors'], checkpoints: STOCK_CHECKPOINTS }, paths: { 'minimax_h3_fl2va_pruned_int8_convrot.safetensors': 'approved/h3.safetensors', 'z_image_turbo_bf16.safetensors': '' } })
  await app.models.loadModels()
  assert.equal(app.models.isInstalled(QWEN), true)
  assert.equal(app.models.isInstalled(MINIMAX), true, 'server-approved model path remains an explicit source of truth')
  assert.equal(app.models.isInstalled('z-image-turbo-t2i.api.json'), false)
  app.state.paths = {}
  app.state.lists = { diffusion_models: [], checkpoints: ['qwen_image_2.1_int8_convrot.safetensors'] }
  await app.models.loadModels()
  assert.equal(app.models.isInstalled(QWEN), false, 'same-named checkpoint is not an executable UNET workflow')
  app.state.pathError = true
  await app.models.loadModels()
  assert.equal(app.models.modelInventoryAtom.get().status, 'error')
  assert.match(app.models.modelInventoryAtom.get().error, /Model paths:.*paths offline/)
  assert.equal(app.models.modelCandidates(false).find(model => model.id === QWEN).missing.length, 0)
})

test('local unknown availability does not override deliberate LAN and cloud execution semantics', async () => {
  const app = await modelHarness({ failures: ['diffusion_models', 'checkpoints'], lan: true, remote: true })
  await app.models.loadModels()
  assert.equal(app.models.isInstalled(QWEN, 'local'), false)
  assert.equal(app.models.isInstalled(QWEN, 'auto'), true)
  assert.equal(app.models.isInstalled(QWEN, 'worker'), true)
  app.state.cloud = true
  assert.equal(app.models.isInstalled(MINIMAX), true, 'cloud availability is server-owned rather than a local-file claim')
  assert.equal(app.models.isInstalled('unknown-workflow.api.json'), false)
  assert.equal(app.models.modelInventoryAtom.get().files.length, 0)
})
