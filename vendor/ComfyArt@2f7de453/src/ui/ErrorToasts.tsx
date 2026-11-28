import { useEffect } from 'react'
import { atom, useToasts, useValue } from 'tldraw'

const errorAtom = atom<{ text: string; n: number; severity: 'error' | 'success' } | null>('error', null)
let count = 0

export const reportError = (text: string) => errorAtom.set({ text, n: ++count, severity: 'error' })
export const reportSuccess = (text: string) => errorAtom.set({ text, n: ++count, severity: 'success' })

/** Home has no tldraw ToastProvider; it observes the same notification store directly. */
export function ErrorNotice() {
  const error = useValue(errorAtom)
  if (!error) return null
  return <div className="ca-home__notice" role={error.severity === 'error' ? 'alert' : 'status'}><span>{error.text}</span><button type="button" onClick={() => errorAtom.set(null)} aria-label="关闭通知">×</button></div>
}

export function ErrorToasts() {
  const toasts = useToasts()
  const error = useValue(errorAtom)
  useEffect(() => {
    if (!error) return
    const [title, ...rest] = error.text.split('\n')
    toasts.addToast({ id: `error-${error.n}`, title, description: rest.join('\n') || undefined, severity: error.severity })
  }, [error, toasts])
  return null
}
