import { useEffect, useId, useRef, useState } from 'react'
import { useValue } from 'tldraw'
import { api } from '../comfy'
import { dshSyncAtom, loadChats, openChat, type BotChat } from '../bot'
import { Icons } from './icons'
import './NativeSessionControls.css'

export function NativeSessionControls({ chat }: { chat: BotChat }) {
  const [id, setId] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const actionEpoch = useRef(0)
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
  }, [chat.id, chat.project, chat.busy])
  useEffect(() => {
    actionEpoch.current++
    setExpanded(false); setPending(false)
    return () => { actionEpoch.current++ }
  }, [chat.id, chat.project])

  async function action(archive?: boolean) {
    if (pending || chat.busy) return
    const epoch = actionEpoch.current
    setPending(true); setError('')
    try {
      if (typeof archive === 'boolean') {
        const response = await api('/comfyart/bot/chats/' + encodeURIComponent(chat.id) + '/archive', {
          method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({archived: archive}),
        })
        const body = await response.json()
        if (!response.ok) throw new Error(body.error || '归档状态未变更')
      }
      if (epoch !== actionEpoch.current) return
      await openChat(chat.id)
      if (epoch === actionEpoch.current) await loadChats()
    } catch(e) { if (epoch === actionEpoch.current) setError(e instanceof Error ? e.message : String(e)) }
    finally { if (epoch === actionEpoch.current) setPending(false) }
  }

  const reason = error || sync?.error || ''
  const historyUnavailable = /history_unavailable/i.test(reason)
  const notice = reason ? (historyUnavailable ? '历史记录待同步' : '同步暂未完成') : ''
  const locked = pending || chat.busy
  const shortId = id.length > 18 ? id.slice(0, 8) + '…' + id.slice(-6) : id
  const toggleLabel = expanded ? '收起会话详情' : '展开会话详情'
  const lockHint = chat.busy ? '对话结束后可操作' : pending ? '正在同步会话' : ''

  return <section className="ca-native-session" aria-label="DSH 会话">
    <div className="ca-native-session__row">
      <div className="ca-native-session__identity">
        <span className="ca-native-session__name">DSH 会话</span>
        <span className="ca-native-session__state" role="status">{chat.archived ? '已归档' : chat.busy ? '对话中' : '进行中'}</span>
      </div>
      <div className="ca-native-session__actions">
        <button type="button" className="ca-native-session__action" disabled={locked} title={lockHint || '同步 DSH 历史记录'} aria-label="同步 DSH 记录" onClick={() => void action()}>
          <span className="ca-native-session__icon" aria-hidden="true">{Icons.restore}</span><span>{pending ? '同步中' : '同步'}</span>
        </button>
        <button type="button" className="ca-native-session__action ca-native-session__action--secondary" disabled={locked} title={lockHint || (chat.archived ? '恢复会话' : '归档会话')} aria-label={chat.archived ? '恢复会话' : '归档会话'} onClick={() => void action(!chat.archived)}>{chat.archived ? '恢复' : '归档'}</button>
        <button type="button" className="ca-native-session__details-toggle" title={toggleLabel} aria-label={toggleLabel} aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>
          <span className="ca-native-session__icon" aria-hidden="true">{Icons.chevron}</span>
        </button>
      </div>
    </div>
    {notice && <p className="ca-native-session__notice" role="status"><span aria-hidden="true" className="ca-native-session__notice-dot" />{notice}</p>}
    {expanded && <div className="ca-native-session__details" id={detailsId}>
      {id && <div className="ca-native-session__session-id"><span>会话 ID</span><code title={id} aria-label={'完整会话 ID：' + id}>{shortId}</code></div>}
      {reason ? <>
        <p className="ca-native-session__next">{historyUnavailable ? '当前对话可继续。待本轮结束后点“同步”；若刚更新桥接，请在下次启动 DSH 后重试。' : '稍后点“同步”重试；如持续出现，请查看下方技术信息。'}</p>
        <div className="ca-native-session__technical"><span>技术信息</span><pre tabIndex={0} aria-label="原始技术原因">{reason}</pre></div>
      </> : sync?.source === 'dsh-native-text' ? <p className="ca-native-session__next">{sync.limited ? '已同步部分文本记录。' : '已同步文本记录。'}工具详情保留在 DSH。</p> : <p className="ca-native-session__next">可手动同步 DSH 历史记录。</p>}
    </div>}
  </section>
}
