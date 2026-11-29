import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import vm from 'node:vm'

const FEATURES = ['generate', 'video', 'refVideo', 'motion', 'lipsync']
const clone = (value) => structuredClone(value)
const node = (class_type, inputs, title) => ({ class_type, inputs, _meta: { title } })
const fixtures = {
  'comfyart/workflow-config.json': { generate: 'First.json', refVideo: 'Ref2VA.json' },
  'comfyart/workflows/generate/First.json': { prompt: node('Text', { text: 'first', width: 640, height: 384 }, '@prompt @size'), save: node('SaveImage', { images: ['prompt', 0] }, '@save') },
  'comfyart/workflows/refVideo/Ref2VA.json': { prompt: node('Text', { text: 'video', width: 640, height: 384 }, '@prompt @size'), loader: node('UNETLoader', { unet_name: 'ref2va.safetensors', weight_dtype: '' }, '@unet'), save: node('SaveVideo', { video: ['prompt', 0] }, '@save') },
}
const fixtureInfo = {
  Text: { input: { required: { text: ['STRING'], width: ['INT'], height: ['INT'] } } },
  UNETLoader: { input: { required: { unet_name: [['ref2va.safetensors']], weight_dtype: [['', 'default']] } } },
  SaveImage: { input: { required: { images: ['IMAGE'] } } },
  SaveVideo: { input: { required: { video: ['VIDEO'] } } },
}

async function harness({ live = false, files = clone(fixtures), info = fixtureInfo } = {}) {
  const requests = []
  const base = process.env.COMFY_URL || 'http://127.0.0.1:8188'
  const api = async (path) => {
    requests.push(path)
    assert(!path.includes('/prompt'), 'tests only read metadata and construct graphs')
    assert(path === '/object_info' || path === '/models/diffusion_models' || path.startsWith('/comfyart/userdata/') || path.startsWith('/userdata?dir='), 'metadata-only request: ' + path)
    if (live) return fetch(base + '/api' + path, { method: 'GET' })
    const value = path === '/object_info' ? info : path === '/models/diffusion_models' ? ['ref2va.safetensors'] : {}
    return { ok: true, status: 200, json: async () => clone(value) }
  }
  const readUserJson = async (path, fallback) => {
    if (!live) return clone(files[path] ?? fallback)
    const response = await api('/comfyart/userdata/' + encodeURIComponent(path))
    if (response.status === 204 || response.status === 404) return fallback
    assert(response.ok, 'read workflow metadata: ' + response.status)
    return response.json()
  }
  const listUserFiles = async (path) => {
    if (!live) return Object.keys(files).filter(f => f.startsWith(path + '/')).map(f => f.slice(path.length + 1))
    const response = await api('/userdata?dir=' + encodeURIComponent(path))
    if (response.status === 404) return []
    assert(response.ok, 'list workflow files: ' + response.status)
    return (await response.json()).map(f => f.replaceAll('\\', '/'))
  }
  const builtinLoads = []
  const loadNamed = async (file, ...names) => { builtinLoads.push(file); const id = Object.fromEntries(names.map(name => [name, name])); return { id, graph: Object.fromEntries(names.map(name => [name, node('Builtin', {}, name)])) } }
  const comfy = { loadWorkflow: async () => { throw Error('no workflow fallback') }, mediaMeta: async () => ({ seconds: 5 }), refKind: src => /\.(mp4|webm)$/.test(src) ? 'video' : /\.(wav|mp3)$/.test(src) ? 'audio' : 'image', uploadImage: async () => { throw Error('no uploads') }, validTarget: value => value, viewUrl: value => value, loadNamed, api, readUserJson, listUserFiles, titleTags: n => (n._meta?.title ?? '').toLowerCase().match(/@[a-z0-9]+/g) ?? [], cloudMode: () => false, defaultTarget: () => 'local', lanMode: () => false, loadModelPaths: async () => ({}), writeUserJson: async () => { throw Error('read-only test') }, writeUserText: async () => { throw Error('read-only test') } }
  const mocks = { tldraw: { useValue: () => undefined, createShapeId: () => 'shape:test', atom: (_name, initial) => { let value = initial; return { get: () => value, set: next => { value = next } } } }, './comfy': comfy, './i18n': { t: (key, ...args) => [key, ...args].join(': ') }, './instances': { lanHas: () => false }, './workflows': { randomSeed: () => 42, annotated: src => src },
    'react': { useEffect: () => {}, useRef: value => ({ current: value }), useState: value => [value, () => {}] },
    'react/jsx-runtime': { jsx: () => null, jsxs: () => null, Fragment: 'fragment' },
    './bot': { DSH_PROVIDER: 'dsh-workbench', currentChat: () => null, busy: () => false, dshConnectionIssue: () => null, dshSessionAtom: { get: () => ({}) }, ensureDshProjectChat: async () => { throw Error('no DSH calls') }, getBotProjectId: () => 'test-project', sendMessage: async () => { throw Error('no DSH calls') } },
    './workflowDrafts': { createBrowserWorkflowDraftRepository: async () => { throw Error('no workflow writes') } },
    './ui/AgentPanel': { chatViewAtom: { get: () => ({}), set: () => {} } },
    './llm': { ask: async () => { throw Error('no LLM') }, stripThink: text => text },
    './jobs': { freeSpot: () => [0, 0], spawnHolder: () => 'holder', startJob: (_editor, _id, built) => built },
    './shapes/GeneratorShape': { GENERATOR: 'generator' },
    './refModes': { applyRefs: () => {}, PALETTE_MODE: 'palette', refControlsOf: () => [], refHints: () => [], refLimit: () => 2, refModesOf: () => [], refStrengthsOf: () => [], usableRefs: (_model, refs) => refs.map(src => ({ src })) },
    './palette': { paletteImage: () => { throw Error('no palette') }, palettePrompt: () => '' },
    './genOptions': { SHOTS: [], STYLES: [], RATIOS: ['1:1', '16:9'], VIDEO_RATIOS: ['16:9', '1:1'] } }
  const cache = new Map()
  const linking = new Map()
  const context = vm.createContext({ console, structuredClone, encodeURIComponent, decodeURIComponent })
  async function load(name) {
    if (linking.has(name)) return linking.get(name)
    const ready = (async () => {
      let module
      if (mocks[name]) {
        const values = mocks[name]
        module = new vm.SyntheticModule(Object.keys(values), function () { for (const [key, value] of Object.entries(values)) this.setExport(key, value) }, { context, identifier: name })
      } else {
        const extension = name === './workbenchAssistant' ? '.tsx' : '.ts'
        const source = await readFile(new URL('../src/' + name.slice(2) + extension, import.meta.url), 'utf8')
        const output = extension === '.tsx'
          ? (await (await import('vite')).transformWithOxc(source, name + extension, { jsx: { runtime: 'automatic' } })).code
          : stripTypeScriptTypes(source, { mode: 'transform' })
        module = new vm.SourceTextModule(output, { context, identifier: name })
      }
      cache.set(name, module)
      await module.link(specifier => load(specifier))
      return module
    })()
    linking.set(name, ready)
    return ready
  }
  const models = await load('./models')
  await models.evaluate()
  return { models: models.namespace, workflows: cache.get('./customWorkflows').namespace, markers: cache.get('./customMarkers').namespace, files, requests, builtinLoads, load }
}

test('configured Ref2VA workflow is selectable even when built-in FL2VA weight is absent', async (t) => {
  const app = await harness({ live: process.env.COMFY_LIVE === '1' })
  await app.workflows.loadWorkflowConfig()
  await app.models.loadModels()
  const configured = app.workflows.workflowConfigAtom.get().refVideo
  assert(configured, 'fixture includes a configured reference-video workflow')
  const expected = 'custom:refVideo:' + encodeURIComponent(configured)
  const videos = app.models.installedModels(true)
  assert(videos.some(m => m.id === expected), 'installedModels(true) must include ' + expected + '; actual: ' + JSON.stringify(videos.map(m => m.id)))
  const params = await app.workflows.customParams(expected)
  const values = { prompt: 'workflow-selection-regression', seconds: 5, ...params.defaultSize }
  for (const marker of ['image', 'image2', 'video', 'audio']) if (params.markers[marker]) values[marker] = 'fixtures/reference.' + (marker.startsWith('image') ? 'png' : marker === 'video' ? 'mp4' : 'wav')
  const source = await app.workflows.readCustomWorkflow('refVideo', configured)
  const built = await app.workflows.customGraph('refVideo', values, undefined, configured)
  const weights = graph => Object.values(graph).filter(node => /load/i.test(node.class_type)).flatMap(node => Object.entries(node.inputs).filter(([, value]) => typeof value === 'string' && /[.](safetensors|gguf|ckpt|pth|onnx|bin)$/i.test(value)).map(([key, value]) => ({ node: node.class_type, key, value })))
  assert.equal(JSON.stringify(weights(built.graph)), JSON.stringify(weights(source)), 'constructing a selected file preserves every model filename')
  assert(Object.values(built.graph).some(node => Object.values(node.inputs).includes('workflow-selection-regression')))
  if (process.env.COMFY_LIVE === '1') t.diagnostic(JSON.stringify({ selected: expected, defaultImage: app.models.agentModels(false)[0]?.id, defaultVideo: app.models.agentModels(true)[0]?.id, available: params.available, missing: params.missing, defaultSize: params.defaultSize, videoCandidates: app.models.modelCandidates(true).map(({ id, available, missing }) => ({ id, available, missing })), weights: weights(built.graph), metadataOnly: app.requests.every(path => path !== '/prompt'), requestCount: app.requests.length }))
})


test('pure text file models do not advertise image references and auto defaults prefer assigned files', async () => {
  const files = clone(fixtures)
  files['comfyart/workflows/refVideo/AUnassigned.json'] = clone(files['comfyart/workflows/refVideo/Ref2VA.json'])
  const withImage = clone(files['comfyart/workflows/generate/First.json'])
  withImage.image = node('LoadImage', { image: 'sample.png' }, '@image')
  files['comfyart/workflows/generate/WithImage.json'] = withImage
  const app = await harness({ files, info: { ...fixtureInfo, LoadImage: { input: { required: { image: ['STRING'] } } } } })
  await app.workflows.loadWorkflowConfig()
  assert.equal(app.models.modelOf('custom:generate:First.json').refs, undefined)
  assert.equal(app.models.modelOf('custom:generate:WithImage.json').refs, 'custom')
  assert.equal(app.models.agentModels(false)[0].id, 'custom:generate:First.json')
  assert.equal(app.models.agentModels(true)[0].id, 'custom:refVideo:Ref2VA.json')
  app.models.modelPrefsAtom.set({ auto: false, enabled: ['custom:generate:WithImage.json'] })
  assert.equal(app.models.agentModels(false)[0].id, 'custom:generate:WithImage.json')
})

test('empty actual weight combo is missing while empty dtype and negative strings are not model names', async () => {
  const files = clone(fixtures)
  files['comfyart/workflows/refVideo/Ref2VA.json'].loader.inputs.unet_name = ''
  files['comfyart/workflows/refVideo/Ref2VA.json'].loader.inputs.negative_prompt = ''
  const app = await harness({ files })
  await app.workflows.loadWorkflowConfig()
  const entry = app.workflows.workflowCatalogAtom.get().find(entry => entry.file === 'Ref2VA.json')
  assert.equal(entry.available, false)
  assert.deepEqual([...entry.missing], ['UNETLoader.unet_name: (empty)'])
})

test('bound media placeholders are inputs, not missing model dependencies', async () => {
  const files = clone(fixtures)
  const graph = clone(files['comfyart/workflows/refVideo/Ref2VA.json'])
  graph.image = node('LoadImage', { image: 'old-placeholder.png' }, '@image')
  files['comfyart/workflows/refVideo/Media.json'] = graph
  const info = { ...fixtureInfo, LoadImage: { input: { required: { image: [['existing.png']] } } } }
  const app = await harness({ files, info })
  await app.workflows.loadWorkflowConfig()
  const entry = app.workflows.workflowCatalogAtom.get().find(entry => entry.file === 'Media.json')
  assert.equal(entry.available, true, JSON.stringify(entry.missing))
  const built = await app.workflows.customGraph('refVideo', { image: 'new-reference.png', prompt: 'selected' }, undefined, 'Media.json')
  assert.equal(built.graph.image.inputs.image, 'new-reference.png')
})

test('video, frame, motion, lipsync and storyboard builders all honor their explicit file', async () => {
  const files = clone(fixtures)
  const base = clone(files['comfyart/workflows/refVideo/Ref2VA.json'])
  base.prompt.inputs.which = 'selected'
  files['comfyart/workflows/video/Video.json'] = clone(base)
  const image = node('LoadImage', { image: 'old.png' }, '@image')
  files['comfyart/workflows/video/Frames.json'] = { ...clone(base), image }
  files['comfyart/workflows/motion/Motion.json'] = { ...clone(base), image, video: node('LoadVideo', { file: 'old.mp4' }, '@video') }
  files['comfyart/workflows/lipsync/Lips.json'] = { ...clone(base), image, audio: node('LoadAudio', { audio: 'old.wav' }, '@audio') }
  const app = await harness({ files })
  const module = await app.load('./videoGraphs')
  await module.evaluate()
  const { t2vGraph, imageToVideoGraph, motionGraph, lipSyncGraph, storyboardGraph } = module.namespace
  const built = [
    await t2vGraph('text', 16 / 9, 5, 1280 * 720, 'Video.json'),
    await imageToVideoGraph('first.png', 'text', 16 / 9, 5, null, 1280 * 720, 'Frames.json'),
    await motionGraph('first.png', 'motion.mp4', 'text', 16 / 9, 5, 1280 * 720, 'Motion.json'),
    await lipSyncGraph('first.png', 'speech.wav', 'text', 16 / 9, 5, 1280 * 720, 'Lips.json'),
  ]
  for (const item of built) {
    assert.equal(item.graph.prompt.inputs.which, 'selected')
    assert.equal(item.graph.prompt.inputs.text, 'text')
    assert.equal(item.graph.prompt.inputs.width, 1280)
    assert.equal(item.graph.prompt.inputs.height, 720)
  }
  const storyboard = await storyboardGraph([{ prompt: 'scene', duration: 5 }], 16 / 9, null, 1280 * 720, 'Video.json')
  assert.equal(storyboard.graph['s0:prompt'].inputs.which, 'selected')
  assert.equal(storyboard.graph['s0:prompt'].inputs.text, 'scene')
  assert.equal(storyboard.graph['s0:prompt'].inputs.height, 720)
  assert.equal(app.builtinLoads.length, 0)
  app.workflows.workflowConfigAtom.set({ video: 'Video.json' })
  const builtin = await t2vGraph('builtin', 1, 5, 245760, null)
  assert.equal(builtin.graph.prompt.class_type, 'Builtin')
  assert.deepEqual(app.builtinLoads, ['t2v-minimax-h3.api.json'])
  const assigned = await t2vGraph('assigned', 1, 5, 245760)
  assert.equal(assigned.graph.prompt.inputs.which, 'selected')
})

test('catalog lists every saved generator feature and reports exact missing dependencies', async () => {
  const files = clone(fixtures)
  const info = clone(fixtureInfo)
  info.LoadImage = { input: { required: { image: [['placeholder.png']] } } }
  info.LoadVideo = { input: { required: { file: ['STRING'] } } }
  info.LoadAudio = { input: { required: { audio: ['STRING'] } } }
  for (const feature of FEATURES) {
    const graph = clone(files['comfyart/workflows/refVideo/Ref2VA.json'])
    if (feature === 'motion' || feature === 'lipsync') graph.image = node('LoadImage', { image: 'placeholder.png' }, '@image')
    if (feature === 'motion') graph.video = node('LoadVideo', { file: 'motion.mp4' }, '@video')
    if (feature === 'lipsync') graph.audio = node('LoadAudio', { audio: 'speech.wav' }, '@audio')
    files['comfyart/workflows/' + feature + '/Saved.json'] = graph
  }
  const broken = clone(files['comfyart/workflows/refVideo/Ref2VA.json'])
  broken.loader.inputs.unet_name = 'not-installed.safetensors'
  files['comfyart/workflows/refVideo/MissingWeight.json'] = broken
  files['comfyart/workflows/generate/MissingNode.json'] = { prompt: node('MissingEncoder', { text: 'prompt' }, '@prompt'), save: node('SaveImage', { images: ['prompt', 0] }, '@save') }
  const app = await harness({ files, info })
  await app.workflows.loadWorkflowConfig()
  await app.models.loadModels()
  const entries = app.workflows.workflowCatalogAtom.get()
  for (const feature of FEATURES) {
    const found = entries.find(entry => entry.feature === feature && entry.file === 'Saved.json')
    assert(found, feature + ' saved independently of assignment')
    assert.equal(found.available, true, JSON.stringify(found.missing))
    assert.equal(found.id, 'custom:' + feature + ':Saved.json')
    assert.equal(app.models.isVideo(found.id), feature !== 'generate')
    assert.equal(app.models.modelOf(found.id).file, 'Saved.json')
  }
  const missingWeight = entries.find(entry => entry.file === 'MissingWeight.json')
  assert.equal(missingWeight.available, false)
  assert.deepEqual([...missingWeight.missing], ['UNETLoader.unet_name: not-installed.safetensors'])
  assert(entries.find(entry => entry.file === 'MissingNode.json').missing.some(item => item === 'Node: MissingEncoder'))
  assert(!entries.find(entry => entry.file === 'Ref2VA.json').missing.some(item => /dtype|negative/.test(item)))
  assert(app.models.modelCandidates(true).some(model => model.id === missingWeight.id && model.available === false))
  assert(!app.models.installedModels(true).some(model => model.id === missingWeight.id))
  assert(app.models.modelCandidates(true).find(model => model.id === 't2v-minimax-h3.api.json').missing.includes('minimax_h3_fl2va_pruned_int8_convrot.safetensors'))
})

test('custom parameters stay bound to the selected file and legacy generate follows assignment', async () => {
  const files = clone(fixtures)
  const other = clone(files['comfyart/workflows/generate/First.json'])
  other.prompt.inputs.width = 1280
  other.prompt.inputs.height = 720
  files['comfyart/workflows/generate/Other.json'] = other
  const app = await harness({ files })
  await app.workflows.loadWorkflowConfig()
  app.workflows.workflowConfigAtom.set({ generate: 'Other.json' })
  const own = await app.workflows.customParams('custom:generate:First.json')
  const legacy = await app.workflows.customParams('custom:generate')
  assert.equal(own.file, 'First.json')
  assert.equal(own.defaultSize.width, 640)
  assert.equal(own.defaultSize.height, 384)
  assert.equal(legacy.file, 'Other.json')
  assert.equal(legacy.defaultSize.width, 1280)
  assert.equal(app.models.modelOf('custom:generate').file, 'Other.json')
  assert.equal(app.models.modelOf('custom:generate').id, 'custom:generate')
  app.models.modelPrefsAtom.set({ auto: false, enabled: ['custom:generate'] })
  assert.equal(app.models.agentModels(false)[0].id, 'custom:generate:Other.json')
  const legacyBuilt = await app.workflows.customGraph('generate', { prompt: 'legacy' })
  assert.equal(legacyBuilt.graph.prompt.inputs.width, 1280)
  const ownBuilt = await app.workflows.customGraph('generate', { prompt: 'selected' }, undefined, 'First.json')
  assert.equal(ownBuilt.graph.prompt.inputs.width, 640)
})

test('fixed workflows stay selectable without inventing a size input', async () => {
  const files = clone(fixtures)
  files['comfyart/workflows/generate/Fixed.json'] = { prompt: node('Text', { text: 'fixed' }, '@prompt'), save: node('SaveImage', { images: ['prompt', 0] }, '@save') }
  const app = await harness({ files })
  await app.workflows.loadWorkflowConfig()
  const entry = app.workflows.workflowCatalogAtom.get().find(entry => entry.file === 'Fixed.json')
  assert.equal(entry.available, true)
  assert.equal(entry.sizeMode, 'fixed')
  assert.equal(entry.defaultSize, undefined)
  const built = await app.workflows.customGraph('generate', { prompt: 'new', width: 800, height: 600 }, undefined, 'Fixed.json')
  assert.equal(built.graph.prompt.inputs.width, undefined)
  assert.equal(built.graph.prompt.inputs.height, undefined)
})

test('real modelSelectionPatch onPick preserves editable video size through targetSize and generate builders', async () => {
  const files = clone(fixtures)
  const editable = files['comfyart/workflows/refVideo/Ref2VA.json']
  editable.prompt.inputs.width = 1280
  editable.prompt.inputs.height = 720
  const fixed = clone(editable)
  fixed.prompt._meta.title = '@prompt'
  files['comfyart/workflows/refVideo/Fixed.json'] = fixed
  const app = await harness({ files })
  await app.workflows.loadWorkflowConfig()
  const generator = await app.load('./generate')
  const assistant = await app.load('./workbenchAssistant')
  await generator.evaluate()
  await assistant.evaluate()
  const before = generatorShape('t2v-minimax-h3.api.json', { videoMode: 'frames', scenes: [{ prompt: 'stale storyboard', duration: 5 }] })
  before.props = { ...before.props, resolution: '768p', ratio: '1:1', cw: 1024, ch: 1024 }
  const selection = assistant.namespace.modelSelectionPatch('custom:refVideo:Ref2VA.json')
  const next = { ...before.props, ...selection.props }
  const [w, h] = generator.namespace.targetSize(next)
  assert.equal(w, 1280)
  assert.equal(h, 720)
  const shape = { ...before, props: { ...next, w, h }, meta: { ...before.meta, ...selection.meta } }
  assert.equal(shape.meta.videoMode, 'refs')
  assert.equal(shape.meta.scenes, null)
  const built = await generator.namespace.generate({}, shape, () => {})
  assert.equal(built.graph.prompt.inputs.width, 1280)
  assert.equal(built.graph.prompt.inputs.height, 720)
  assert.equal(built.graph.loader.inputs.unet_name, 'ref2va.safetensors')
  const edited = { ...shape, props: { ...shape.props, cw: 1000, ch: 562 } }
  assert.deepEqual([...generator.namespace.targetSize(edited.props)], [1000, 562])
  const customSize = await generator.namespace.generate({}, edited, () => {})
  assert.equal(customSize.graph.prompt.inputs.width, 1000)
  assert.equal(customSize.graph.prompt.inputs.height, 562)
  const fixedPick = assistant.namespace.modelSelectionPatch('custom:refVideo:Fixed.json')
  assert.equal(app.models.modelOf(fixedPick.props.workflow).sizeMode, 'fixed')
  assert.equal(fixedPick.props.cw, undefined)
  assert.equal(fixedPick.props.ch, undefined)
  const fixedShape = { ...edited, props: { ...edited.props, ...fixedPick.props }, meta: { ...edited.meta, ...fixedPick.meta } }
  const fixedBuilt = await generator.namespace.generate({}, fixedShape, () => {})
  assert.equal(fixedBuilt.graph.prompt.inputs.width, 1280)
  assert.equal(fixedBuilt.graph.prompt.inputs.height, 720)
  assert.equal(app.builtinLoads.length, 0)
})

test('new file-model cards use literal workflow dimensions including non-32 sizes', async () => {
  const files = clone(fixtures)
  files['comfyart/workflows/refVideo/Ref2VA.json'].prompt.inputs.width = 1280
  files['comfyart/workflows/refVideo/Ref2VA.json'].prompt.inputs.height = 720
  const app = await harness({ files })
  await app.workflows.loadWorkflowConfig()
  const generator = await app.load('./generate')
  await generator.evaluate()
  let created
  const editor = { getShapeUtil: () => ({ getDefaultProps: () => ({ resolution: '1K', ratio: '1:1', cw: 1024, ch: 1024 }) }), createShape: shape => { created = shape } }
  generator.namespace.createGenerator(editor, true, { workflow: 'custom:refVideo:Ref2VA.json' }, false)
  assert.equal(created.props.resolution, 'custom')
  assert.equal(created.props.cw, 1280)
  assert.equal(created.props.ch, 720)
  assert.equal(created.props.w, 1280)
  assert.equal(created.props.h, 720)
  const shape = generatorShape(created.props.workflow, { videoMode: 'frames' })
  shape.props = { ...shape.props, ...created.props }
  const built = await generator.namespace.generate({}, shape, () => {})
  assert.equal(built.graph.loader.inputs.unet_name, 'ref2va.safetensors')
  assert.equal(built.graph.prompt.inputs.width, 1280)
  assert.equal(built.graph.prompt.inputs.height, 720)
  assert.equal(app.builtinLoads.length, 0)
})

test('empty installed-model list and removed selected files never silently fall back', async () => {
  const app = await harness()
  await app.workflows.loadWorkflowConfig()
  await app.models.loadModels()
  const generator = await app.load('./generate')
  await generator.evaluate()
  delete app.files['comfyart/workflows/generate/First.json']
  await assert.rejects(generator.namespace.generate({}, generatorShape('custom:generate:First.json'), () => {}), /Workflow not found/)
  await assert.rejects(generator.namespace.generate({}, generatorShape('custom:generate:Unknown.json'), () => {}), /Unknown workflow/)
  app.workflows.workflowCatalogAtom.set([])
  app.models.installedAtom.set([])
  assert.equal(app.models.agentModels(true).length, 0)
  assert.equal(app.models.isInstalled('r2v-minimax-h3.api.json'), false)
  await assert.rejects(generator.namespace.generate({}, generatorShape('r2v-minimax-h3.api.json'), () => {}), /未就绪|not ready/)
  assert.equal(app.builtinLoads.length, 0)
})

test('file ids round-trip encoded filenames and reject malformed paths', async () => {
  const app = await harness()
  const module = await app.load('./workflowSelection')
  await module.evaluate()
  const { workflowModelId, parseWorkflowModelId } = module.namespace
  const file = '图像 A:B.json'
  const id = workflowModelId('refVideo', file)
  assert.equal(id, 'custom:refVideo:' + encodeURIComponent(file))
  assert.equal(parseWorkflowModelId(id).file, file)
  assert.equal(parseWorkflowModelId('custom:other:a.json'), null)
  assert.equal(parseWorkflowModelId('custom:refVideo:%ZZ'), null)
  assert.equal(parseWorkflowModelId('custom:refVideo:..%2Fother.json'), null)
})

const generatorShape = (workflow, meta = {}) => ({ id: 'card', props: { prompt: 'per card', count: 1, workflow, duration: 5, transparent: false, quality: 'standard', style: '', resolution: 'custom', ratio: '5:3', cw: 640, ch: 384 }, meta })

test('generate uses a file-model graph rather than global assignment or built-in fallback', async () => {
  const files = clone(fixtures)
  files['comfyart/workflows/generate/Other.json'] = clone(files['comfyart/workflows/generate/First.json'])
  files['comfyart/workflows/generate/Other.json'].prompt.inputs.which = 'other'
  files['comfyart/workflows/generate/First.json'].prompt.inputs.which = 'selected'
  const app = await harness({ files })
  await app.workflows.loadWorkflowConfig()
  app.workflows.workflowConfigAtom.set({ generate: 'Other.json' })
  const generator = await app.load('./generate')
  await generator.evaluate()
  const built = await generator.namespace.generate({}, generatorShape('custom:generate:First.json'), () => {})
  assert.equal(built.graph.prompt.inputs.which, 'selected')
  assert.equal(built.graph.prompt.inputs.text, 'per card')
  assert.equal(built.graph.prompt.inputs.width, 640)
  assert.equal(built.graph.prompt.inputs.height, 384)
  assert.equal(app.builtinLoads.length, 0)
})

test('explicit reference-video file survives changing the global assigned workflow', async () => {
  const files = clone(fixtures)
  files['comfyart/workflows/refVideo/Other.json'] = clone(files['comfyart/workflows/refVideo/Ref2VA.json'])
  files['comfyart/workflows/refVideo/Other.json'].prompt.inputs.which = 'other'
  files['comfyart/workflows/refVideo/Ref2VA.json'].prompt.inputs.which = 'selected'
  const app = await harness({ files })
  await app.workflows.loadWorkflowConfig()
  app.workflows.workflowConfigAtom.set({ refVideo: 'Other.json' })
  const builders = await app.load('./videoGraphs')
  await builders.evaluate()
  const built = await builders.namespace.r2vGraph([], 'per card prompt', 1, 5, 245760, 'Ref2VA.json')
  assert.equal(built.graph.prompt.inputs.which, 'selected')
  assert.equal(built.graph.prompt.inputs.text, 'per card prompt')
  assert.equal(app.builtinLoads.length, 0)
  await assert.rejects(builders.namespace.r2vGraph([], 'no fallback', 1, 5, 245760, 'Gone.json'), /Workflow not found/)
  await assert.rejects(builders.namespace.r2vGraph([], 'no fallback', 1, 5, 245760, ''), /Workflow not found/)
})

for (const unrelated of ['negative_prompt', 'ref_image_size']) {
  test('linked prompt never overwrites ' + unrelated + ' through fillWorkflow', async () => {
    const app = await harness()
    const graph = { prompt: node('Encoder', { prompt: ['source', 0], [unrelated]: 'unchanged' }, '@prompt') }
    assert.throws(() => app.markers.fillWorkflow(graph, { prompt: 'prompt' }, { prompt: 'new positive' }), /noTextWidget/)
    assert.equal(graph.prompt.inputs[unrelated], 'unchanged')
    assert.deepEqual(graph.prompt.inputs.prompt, ['source', 0])
  })
}

