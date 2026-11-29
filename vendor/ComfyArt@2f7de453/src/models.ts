import { atom } from 'tldraw'

import { api, cloudMode, defaultTarget, lanMode, loadModelPaths, readUserJson, writeUserJson } from './comfy'
import { CUSTOM_GENERATE, getWorkflowSelection, loadWorkflowCatalog, workflowCatalogAtom, workflowConfigAtom } from './customWorkflows'
import { workflowModelId, type GeneratorFeature, type WorkflowCatalogEntry } from './workflowSelection'
import { t } from './i18n'
import { lanHas } from './instances'
import { modelFileMatches, readModelInventory, type ModelInventory } from './modelInventory'

export type { ModelInventory, ModelInventoryFile, ModelInventoryFolder } from './modelInventory'

export interface ModelDef {
  id: string
  label: string
  desc: string
  files: string[]
  video?: boolean
  refs?: 'qwen' | 'latent' | 'custom'
  prompt?: string
  steps?: [string, Record<string, number>]
  sizes?: string[]
  caption?: string
  control?: string
  negative?: [string, string]
  lora?: string | null
  single?: boolean
  feature?: GeneratorFeature
  file?: string
  available?: boolean
  missing?: string[]
  defaultSize?: WorkflowCatalogEntry['defaultSize']
  sizeMode?: WorkflowCatalogEntry['sizeMode']
  markers?: WorkflowCatalogEntry['markers']
}

export const IMAGE_MODELS: ModelDef[] = [
  {
    id: 'qwen-image-2.1-t2i.api.json', label: 'Qwen Image 2.1', desc: t('models.highOverallQualityAccurateChinese'), files: ['qwen_image_2.1_int8_convrot.safetensors'],
    refs: 'qwen', prompt: 'prompt', steps: ['sampler', { fast: 12, standard: 25, high: 40 }], sizes: ['size'], lora: 'qwen-image-2.1',
  },
  {
    id: 'z-image-turbo-t2i.api.json', label: 'Z-Image Turbo', desc: t('models.fast8StepGenerationGreat'), files: ['z_image_turbo_bf16.safetensors'],
    prompt: 'text', sizes: ['size'], lora: 'z-image',
  },
  {
    id: 'krea2-turbo-t2i.api.json', label: 'Krea 2 Turbo', desc: t('models.krea2TurboFast8Step'), files: ['krea2_turbo_int8_convrot.safetensors'],
    prompt: 'text', sizes: ['size'], lora: null,
  },
  {
    id: 'flux2-klein-9b-t2i.api.json', label: 'Flux.2 Klein 9B', desc: t('models.fast4StepGenerationSupports'), files: ['flux-2-klein-9b-nvfp4.safetensors'],
    refs: 'latent', prompt: 'text', sizes: ['size', 'scheduler'], lora: 'flux2-klein',
  },
  {
    id: 'flux3-klein-t2i.api.json', label: 'FLUX.3 Klein', desc: t('models.flux3KleinFast16Step'), files: ['flux3-image-klein-int8-convrot.safetensors'],
    refs: 'latent', prompt: 'text', sizes: ['size'], lora: 'flux3-klein',
  },
  {
    id: 'moss-image-t2i.api.json', label: 'MOSS-Image', desc: t('models.mossImageFullCaption'), files: ['moss_image_sft_int8_convrot.safetensors'],
    prompt: 'text', sizes: ['size'], lora: 'moss-image',
  },
  {
    id: 'minimax-h3-image-t2i.api.json', label: 'MiniMax H3 Image', desc: t('models.minimaxH3Image'), files: ['minimax_h3_image_pruned_int8_convrot.safetensors'],
    refs: 'qwen', prompt: 'prompt', sizes: ['size'], lora: null, single: true,
  },
  {
    id: 'qwen-image-2512-t2i.api.json', label: 'Qwen Image 2512', desc: t('models.solidDetailAndCompositionSupports'), files: ['qwen_image_2512_fp8_e4m3fn.safetensors'],
    prompt: 'text', steps: ['sampler', { fast: 20, standard: 30, high: 50 }], sizes: ['size'], control: 'Qwen-Image-2512-Fun-Controlnet-Union-2602.safetensors', negative: ['negative', 'text'], lora: 'qwen-image',
  },
  {
    id: 'ideogram4-t2i.api.json', label: 'Ideogram 4', desc: t('models.greatAtLayoutLogosAnd'), files: ['ideogram4_fp8_scaled.safetensors', 'ideogram4_unconditional_fp8_scaled.safetensors'],
    prompt: 'text', caption: 'ideogram4-caption.json',
    steps: ['scheduler', { fast: 12, standard: 20, high: 48 }], sizes: ['size', 'scheduler'],
  },
]

export const VIDEO_MODELS: ModelDef[] = [
  { id: 'r2v-minimax-h3.api.json', label: 'MiniMax H3 参考视频', desc: t('models.minimaxH3ReferenceVideo'), files: ['minimax_h3_ref2va_pruned_int8_convrot.safetensors'], video: true, feature: 'refVideo' },
  { id: 't2v-minimax-h3.api.json', label: 'MiniMax H3', desc: t('models.syncedAudioAndVideoSupports'), files: ['minimax_h3_fl2va_pruned_int8_convrot.safetensors'], video: true },
]

export const isVideo = (workflow: string) => {
  const selected = getWorkflowSelection(workflow)
  return selected ? selected.feature !== 'generate' : VIDEO_MODELS.some((m) => m.id === workflow)
}
function customModels(): ModelDef[] {
  return workflowCatalogAtom.get().map((entry) => ({ ...entry, desc: t('customWorkflows.customModelDesc'), files: [], video: entry.feature !== 'generate', lora: null, refs: entry.feature === 'generate' && !entry.markers.image && !entry.markers.image2 ? undefined : 'custom' }))
}

export function modelOf(workflow: string): ModelDef | undefined {
  const selected = getWorkflowSelection(workflow)
  const model = selected
    ? customModels().find((m) => m.feature === selected.feature && m.file === selected.file)
    : [...IMAGE_MODELS, ...VIDEO_MODELS].find((m) => m.id === workflow)
  return model && workflow === CUSTOM_GENERATE ? { ...model, id: CUSTOM_GENERATE } : model
}

export interface ModelPrefs { auto: boolean; enabled: string[] }

const FILE = 'comfyart/models.json'
const ALL = [...IMAGE_MODELS, ...VIDEO_MODELS].map((m) => m.id)

export const modelPrefsAtom = atom<ModelPrefs>('model prefs', { auto: true, enabled: ALL })
export const installedAtom = atom<string[] | null>('installed models', null)
/** Files detected on this backend are separate from executable workflow choices. */
export const modelInventoryAtom = atom<ModelInventory>('model inventory', { status: 'loading', files: [] })
const missingBuiltinAtom = atom<Record<string, string[]>>('missing builtin models', {})

export async function loadModels() {
  modelInventoryAtom.set({ status: 'loading', files: [] })
  installedAtom.set(null)
  missingBuiltinAtom.set({})
  const [inventory, [prefsResult, pathsResult]] = await Promise.all([
    readModelInventory(api),
    Promise.allSettled([readUserJson<ModelPrefs | null>(FILE, null), loadModelPaths()]),
  ])
  if (prefsResult.status === 'fulfilled' && prefsResult.value) modelPrefsAtom.set(prefsResult.value)
  const paths = pathsResult.status === 'fulfilled' ? pathsResult.value : {}
  const names = inventory.files.filter((file) => file.folder === 'diffusion_models').map((file) => file.name)
  // The server's model-path map is verified separately; never infer checkpoint/architecture aliases here.
  const present = (file: string) => names.some((name) => modelFileMatches(file, name)) || (Object.hasOwn(paths, file) && typeof paths[file] === 'string' && !!paths[file].trim())
  const verifiedMissing = pathsResult.status === 'fulfilled' && !inventory.failedFolders?.includes('diffusion_models')
  const builtin = [...IMAGE_MODELS, ...VIDEO_MODELS]
  missingBuiltinAtom.set(Object.fromEntries(builtin.map((m) => [m.id, verifiedMissing ? m.files.filter((file) => !present(file)) : []])))
  installedAtom.set(builtin.filter((m) => m.files.every(present)).map((m) => m.id))
  const errors = [inventory.error,
    prefsResult.status === 'rejected' ? 'Model preferences: ' + String(prefsResult.reason) : undefined,
    pathsResult.status === 'rejected' ? 'Model paths: ' + String(pathsResult.reason) : undefined,
  ].filter((error): error is string => !!error)
  modelInventoryAtom.set(errors.length ? { ...inventory, status: 'error', error: errors.join('; ') } : inventory)
  await loadWorkflowCatalog()
}

export async function saveModelPrefs(prefs: ModelPrefs) {
  modelPrefsAtom.set(prefs)
  await writeUserJson(FILE, prefs)
}

/** All menu choices, including unavailable workflows with actionable missing items. */
export function modelCandidates(video: boolean): ModelDef[] {
  return [
    ...(video ? VIDEO_MODELS : IMAGE_MODELS).map((m) => ({ ...m, available: isInstalled(m.id), missing: isInstalled(m.id) ? [] : missingBuiltinAtom.get()[m.id] ?? (modelInventoryAtom.get().status === 'ready' ? m.files : []) })),
    ...customModels().filter((m) => !!m.video === video),
  ]
}

export function installedModels(video: boolean): ModelDef[] {
  const builtin = (video ? VIDEO_MODELS : IMAGE_MODELS).filter((m) => isInstalled(m.id))
  return [...builtin, ...customModels().filter((m) => !!m.video === video && m.available)]
}

export function agentModels(video: boolean): ModelDef[] {
  const { auto, enabled } = modelPrefsAtom.get()
  const list = installedModels(video)
  if (auto) {
    const assigned = workflowConfigAtom.get()
    const priority = list.filter((m) => m.feature && assigned[m.feature] === m.file)
    const first = new Set(priority.map((m) => m.id))
    return [...priority, ...list.filter((m) => !first.has(m.id))]
  }
  const allowed = enabled.map((id) => {
    const selected = getWorkflowSelection(id)
    return selected ? workflowModelId(selected.feature, selected.file) : id
  })
  const picked = list.filter((m) => allowed.includes(m.id))
  return picked.length ? picked : list.slice(0, 1)
}

export function isInstalled(id: string, runOn = defaultTarget()): boolean {
  if (getWorkflowSelection(id)) return modelOf(id)?.available === true
  if (id.startsWith('custom:')) return false
  const installed = installedAtom.get()
  const def = [...IMAGE_MODELS, ...VIDEO_MODELS].find((m) => m.id === id)
  if (!def) return false
  // Cloud workflow availability is server-owned, not a claim about local model files.
  if (cloudMode()) return true
  const here = installed?.includes(id) ?? false
  if (!lanMode() || runOn === 'local') return here
  const lan = lanHas(def.files, runOn)
  return runOn === 'auto' ? here || lan : lan
}
