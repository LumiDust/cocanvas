export type ModelInventoryFolder = 'diffusion_models' | 'checkpoints'
export interface ModelInventoryFile { name: string; folder: ModelInventoryFolder }
export interface ModelInventory {
  status: 'loading' | 'ready' | 'error'
  files: ModelInventoryFile[]
  error?: string
  failedFolders?: ModelInventoryFolder[]
}

type InventoryRequest = (path: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>
const FOLDERS: ModelInventoryFolder[] = ['diffusion_models', 'checkpoints']
const normalizeName = (name: string) => name.replaceAll('\\', '/')

/** A bare workflow filename may live in a subfolder; explicit paths remain exact. */
export function modelFileMatches(required: string, detected: string): boolean {
  const expected = normalizeName(required)
  const actual = normalizeName(detected)
  return !!expected.trim() && (expected.includes('/') ? expected === actual : expected === actual.split('/').at(-1))
}

/** Observes files, not workflow compatibility; callers supply the authenticated request adapter. */
export async function readModelInventory(request: InventoryRequest): Promise<ModelInventory> {
  const lists = await Promise.all(FOLDERS.map(async (folder): Promise<{ files: ModelInventoryFile[]; error?: string }> => {
    try {
      const response = await request('/models/' + folder)
      if (!response.ok) throw new Error('HTTP ' + response.status)
      const names = await response.json()
      if (!Array.isArray(names) || !names.every((name) => typeof name === 'string' && name.trim())) throw new Error('Expected a filename list')
      return { files: [...new Set<string>(names.map(normalizeName))].map((name) => ({ name, folder })) }
    } catch (error) {
      return { files: [], error: folder + ': ' + (error instanceof Error ? error.message : String(error)) }
    }
  }))
  const files = lists.flatMap((list) => list.files)
  const errors = lists.flatMap((list) => list.error ? [list.error] : [])
  return errors.length ? { status: 'error', files, error: errors.join('; '), failedFolders: FOLDERS.filter((_, index) => !!lists[index].error) } : { status: 'ready', files }
}
