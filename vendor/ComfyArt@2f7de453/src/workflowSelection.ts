import type { PromptGraph } from './comfy'
import { checkWorkflow, type Markers } from './customMarkers'

export const GENERATOR_FEATURES = ['generate', 'video', 'refVideo', 'motion', 'lipsync'] as const
export type GeneratorFeature = typeof GENERATOR_FEATURES[number]
export interface WorkflowSelection { feature: GeneratorFeature; file: string }
export interface WorkflowCatalogEntry extends WorkflowSelection {
  id: string
  label: string
  available: boolean
  missing: string[]
  markers: Markers
  defaultSize?: { width: number; height: number }
  sizeMode: 'editable' | 'fixed'
}
export interface WorkflowNodeInfo {
  input?: { required?: Record<string, unknown[]>; optional?: Record<string, unknown[]> }
}
export type WorkflowNodeInventory = Record<string, WorkflowNodeInfo>

export const workflowModelId = (feature: GeneratorFeature, file: string) => 'custom:' + feature + ':' + encodeURIComponent(file)

export function parseWorkflowModelId(id: string): WorkflowSelection | null {
  const match = /^custom:([^:]+):(.+)$/.exec(id)
  if (!match || !GENERATOR_FEATURES.includes(match[1] as GeneratorFeature)) return null
  try {
    const file = decodeURIComponent(match[2])
    if (!file || /[\\/]/.test(file) || file === '.' || file === '..') return null
    return { feature: match[1] as GeneratorFeature, file }
  } catch { return null }
}

/** Static graph inspection only: never substitutes weights or executes nodes. */
export function inspectWorkflowSelection(feature: GeneratorFeature, file: string, graph: PromptGraph, inventory: WorkflowNodeInventory | null): WorkflowCatalogEntry {
  const { markers, errors } = checkWorkflow(graph, feature)
  const missing = [...errors]
  if (!inventory) missing.push('Node metadata unavailable')
  for (const [id, node] of Object.entries(graph)) {
    const info = inventory?.[node.class_type]
    if (!info) {
      if (inventory) missing.push('Node: ' + node.class_type)
      continue
    }
    if (!/load/i.test(node.class_type)) continue
    const inputs = { ...info.input?.required, ...info.input?.optional }
    for (const [key, value] of Object.entries(node.inputs)) {
      // Inspect declared Loader combos, never arbitrary text as filenames.
      const boundImage = key === 'image' && Object.entries(markers).some(([marker, nodeId]) => nodeId === id && ['image', 'image2', 'base', 'front', 'left', 'back', 'right', 'mask', 'last'].includes(marker))
      if (boundImage || (key === 'file' && markers.video === id) || (key === 'audio' && markers.audio === id)) continue
      const options = inputs[key]?.[0]
      if (typeof value !== 'string' || !Array.isArray(options)) continue
      if (!value && /dtype|negative/i.test(key)) continue
      if (!options.includes(value)) missing.push(node.class_type + '.' + key + ': ' + (value || '(empty)'))
    }
  }
  const size = markers.size ? graph[markers.size]?.inputs : null
  const width = size?.width
  const height = size?.height
  const editable = typeof width === 'number' && width > 0 && typeof height === 'number' && height > 0
  return {
    id: workflowModelId(feature, file), feature, file, label: file.replace(/\.json$/i, ''),
    available: missing.length === 0, missing: [...new Set(missing)], markers,
    ...(editable ? { defaultSize: { width, height } } : {}),
    sizeMode: markers.size || (markers.width && markers.height) ? 'editable' : 'fixed',
  }
}
