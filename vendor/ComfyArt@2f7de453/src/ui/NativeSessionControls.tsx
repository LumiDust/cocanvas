import { useEffect, useState } from 'react'
import { useValue } from 'tldraw'
import { api } from '../comfy'
import { dshSyncAtom, loadChats, openChat, type BotChat } from '../bot'

export function NativeSessionControls({ chat }: { chat: BotChat }) {
  const [id, setId] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const sync = useValue(dshSyncAtom)
  useEffect(() => {
    let live = true
    const controller = new AbortController()
    setId(''); setError('')
    const read = async () => {
      try {
        const response = await api('/comfyart/bot/chats/' + encodeURIComponent(chat.id) + '/session', { cache: 'no-store', signal: controller.signal })
        const body = await response.json()
        if (!response.ok) throw new Error(body.error || '原生会话状态待同步')
        if (live) setId(body.session_id || '')
      } catch(e) { if(live && !controller.signal.aborted) setError(e instanceof Error ? e.message : String(e)) }
    }
    void read()
    const focus = () => { if (!chat.busy) { void read(); void openChat(chat.id).catch(() => {}) } }
    window.addEventListener('focus', focus)
    return () => { live = false; controller.abort(); window.removeEventListener('focus', focus) }
  }, [chat.id, chat.busy])

  async function action(archive?: boolean) {
    setPending(true); setError('')
    try {
      if (typeof archive === 'boolean') {
        const response = await api('/comfyart/bot/chats/' + encodeURIComponent(chat.id) + '/archive', {
          method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({archived: archive}),
        })
        const body = await response.json()
        if (!response.ok) throw new Error(body.error || '归档状态未变更')
      }
      await openChat(chat.id); await loadChats()
    } catch(e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setPending(false) }
  }
  return <div className="cc-native-session">
    {id && <small title={id}>原生会话 {id.slice(0, 20)}…</small>}
    <div><span>{chat.archived ? '已归档' : '进行中'}</span><button type="button" disabled={pending || chat.busy} onClick={() => void action()}>同步 DSH 记录</button><button type="button" disabled={pending || chat.busy} onClick={() => void action(!chat.archived)}>{chat.archived ? '恢复会话' : '归档会话'}</button></div>
    {sync?.source === 'dsh-native-text' && <small>已读回 DSH 原生文本记录{sync.limited ? '（当前为部分记录）' : ''}。工具详情保留在 DSH。</small>}
    {(error || sync?.error) && <small role="status">{error || sync?.error}。若桥刚更新，请在下次重启 DSH 后重新同步。</small>}
  </div>
}
