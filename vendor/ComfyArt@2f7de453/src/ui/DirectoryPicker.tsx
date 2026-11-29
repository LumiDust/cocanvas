import { useEffect, useRef, useState } from 'react'
import { api } from '../comfy'
import { createDirectoryBrowser, type DirectoryPage } from '../workspaceDirectories'
import { Icons } from './icons'
import { useEscape } from './escape'
import './DirectoryPicker.css'

const read = createDirectoryBrowser(api)
interface Props { projectId: string; initialPath: string; onChoose: (path: string) => void; onCancel: () => void }

/** Lives inside ProjectSettings. Navigation and selection are drafts, not filesystem writes. */
export function DirectoryPicker({ projectId, initialPath, onChoose, onCancel }: Props) {
  const [page, setPage] = useState<DirectoryPage | null>(null)
  const [address, setAddress] = useState(initialPath)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const epoch = useRef(0)
  const pending = useRef<AbortController | null>(null)

  async function browse(path: string, offset = 0) {
    pending.current?.abort()
    const controller = new AbortController(), current = ++epoch.current
    pending.current = controller; setLoading(true); setError('')
    try {
      const result = await read(projectId, path, offset, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]))
      if (controller.signal.aborted || current !== epoch.current) return
      setPage(previous => offset && previous?.path === result.path ? { ...result, directories: [...previous.directories, ...result.directories] } : result)
      setAddress(result.path)
    } catch (cause) {
      if (!controller.signal.aborted && current === epoch.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally { if (!controller.signal.aborted && current === epoch.current) setLoading(false) }
  }

  useEffect(() => { void browse(initialPath); return () => { pending.current?.abort(); epoch.current++ } }, [projectId, initialPath])
  const close = () => { pending.current?.abort(); epoch.current++; onCancel() }
  useEscape(true, close)
  const choose = () => { if (!page || loading || error || address.trim() !== page.path) return; pending.current?.abort(); epoch.current++; onChoose(page.path) }
  const root = page?.roots.find(r => page.path.toLocaleLowerCase().startsWith(r.path.toLocaleLowerCase()))?.path ?? ''

  return <section className="ca-directory-picker" role="group" aria-label="选择工作区目录" onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); close() } }}>
    <div className="ca-directory-picker__head"><strong>选择工作区目录</strong><button type="button" className="ca-panel__icon" aria-label="关闭目录选择器" onClick={close}>×</button></div>
    <div className="ca-directory-picker__navigation">
      <label><span className="ca-directory-picker__sr">磁盘或根目录</span><select aria-label="磁盘或根目录" value={root} disabled={loading || !page?.roots.length} onChange={event => void browse(event.target.value)}>{!root && <option value="">选择磁盘</option>}{page?.roots.map(r => <option key={r.path} value={r.path}>{r.name}</option>)}</select></label>
      <button type="button" className="ca-panel__secondary" disabled={loading || !page?.parent} onClick={() => page?.parent && void browse(page.parent)} aria-label="返回上级目录">↑ 上级</button>
    </div>
    <div className="ca-directory-picker__address"><input aria-label="浏览目录路径" disabled={loading} value={address} spellCheck={false} onChange={event => setAddress(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void browse(address) } }} /><button type="button" className="ca-panel__secondary" disabled={loading} onClick={() => void browse(address)}>转到</button></div>
    <div className="ca-directory-picker__current" aria-label="当前目录">{page?.path || '正在读取目录…'}</div>
    <div className="ca-directory-picker__list" aria-busy={loading} role="list" aria-label="子目录">
      {loading && !page && <p>正在读取目录…</p>}
      {page?.directories.map(d => <div key={d.path} role="listitem"><button type="button" className="ca-directory-picker__folder" data-directory-path={d.path} disabled={loading} title={'进入 ' + d.path} onClick={() => void browse(d.path)}><span className="ca-icon">{Icons.folder}</span><span>{d.name}</span><span aria-hidden="true">›</span></button></div>)}
      {!loading && page?.directories.length === 0 && !error && <p>此目录没有子目录，可直接选择当前目录。</p>}
      {page?.has_more && <button type="button" className="ca-directory-picker__more" disabled={loading} onClick={() => page.next_offset !== null && void browse(page.path, page.next_offset)}>{loading ? '正在读取…' : '显示更多目录'}</button>}
    </div>
    {page && address.trim() !== page.path && <p className="ca-directory-picker__hint">路径已输入，点“转到”读取该目录后再选择。</p>}
    {page?.notice && <p className="ca-directory-picker__hint">{page.notice}</p>}
    {error && <div className="ca-directory-picker__error" role="alert"><p>{error}</p><button type="button" className="ca-panel__secondary" disabled={loading} onClick={() => void browse(address)}>重新读取</button></div>}
    <p className="ca-directory-picker__hint">浏览运行共绘的这台电脑，仅选择目录；不会上传文件、创建目录或保存工作区。</p>
    <div className="ca-directory-picker__actions"><button type="button" className="ca-panel__secondary" onClick={close}>取消选择</button><button type="button" className="ca-panel__primary" disabled={loading || !!error || !page || address.trim() !== page.path} onClick={choose}>使用此目录</button></div>
  </section>
}
