import type { WorkbenchRequest } from './workbenchState'

export interface DirectoryEntry { name: string; path: string }
export interface DirectoryPage { path: string; parent: string | null; roots: DirectoryEntry[]; directories: DirectoryEntry[]; next_offset: number | null; has_more: boolean; notice?: string }
const entry = (v: unknown): v is DirectoryEntry => !!v && typeof v === 'object' && typeof (v as DirectoryEntry).name === 'string' && !!(v as DirectoryEntry).name && typeof (v as DirectoryEntry).path === 'string' && !!(v as DirectoryEntry).path

/** Reads host directories only; selecting a path never creates or binds a workspace. */
export function createDirectoryBrowser(request: WorkbenchRequest) {
  return async (project: string, path = '', offset = 0, signal?: AbortSignal): Promise<DirectoryPage> => {
    if (!project.trim()) throw new Error('请先打开项目后选择目录。')
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('目录分页参数无效。')
    const query = new URLSearchParams({ project, offset: String(offset) })
    if (path.trim()) query.set('path', path.trim())
    const response = await request('/comfyart/workbench/directories?' + query, { method:'GET', cache:'no-store', signal })
    const data = await response.json().catch(() => { throw new Error('目录读取返回了无效响应。') })
    if (!response.ok) throw new Error(data.error || '目录读取失败：' + response.status)
    if (!data || typeof data.path !== 'string' || !data.path || (data.parent !== null && typeof data.parent !== 'string')
      || !Array.isArray(data.roots) || !data.roots.every(entry) || !Array.isArray(data.directories) || !data.directories.every(entry)
      || typeof data.has_more !== 'boolean' || (data.next_offset !== null && (!Number.isSafeInteger(data.next_offset) || data.next_offset < 0))
      || data.has_more !== (data.next_offset !== null) || (data.next_offset !== null && data.next_offset <= offset)) throw new Error('目录列表格式无效，请重新读取。')
    return data as DirectoryPage
  }
}

export type NativeDirectoryChoice = { selected: true; path: string } | { selected: false; path: null }

/** Windows owns browsing, new folders and renaming; this only returns the confirmed path. */
export function createNativeDirectoryPicker(request: WorkbenchRequest) {
  return async (project: string, path = '', signal?: AbortSignal): Promise<NativeDirectoryChoice> => {
    if (!project.trim()) throw new Error('请先打开项目后选择目录。')
    const response = await request('/comfyart/workbench/choose-directory', {
      method:'POST', cache:'no-store', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ project, path }), signal,
    })
    const data = await response.json().catch(() => { throw new Error('原生目录窗口返回了无效响应。') })
    if (!response.ok) throw new Error(data.error || '原生目录窗口打开失败：' + response.status)
    if (!data || typeof data.selected !== 'boolean' || (data.selected ? typeof data.path !== 'string' || !data.path : data.path !== null)) throw new Error('原生目录窗口返回的路径无效。')
    return data as NativeDirectoryChoice
  }
}
