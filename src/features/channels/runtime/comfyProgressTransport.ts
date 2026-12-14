import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { resolveSecretTokens } from '@/features/secrets/secretStore';
import type { ComfyUIDependencies } from '../adapters/comfyui/adapter';

/** WebView WebSockets cannot attach custom headers or honor explicit HTTP proxy routes.
 * Callers retain HTTP polling for those connections; credentials are never moved to a URL.
 */
export const openComfyProgressSocket: NonNullable<ComfyUIDependencies['ws']> = async (source, callbacks, headers) => {
  if (Object.keys(headers).length || typeof WebSocket === 'undefined') throw new Error('WebSocket transport unavailable');
  const url = await resolveSecretTokens(source, true);
  const address = new URL(url);
  if (typeof window !== 'undefined' && isTauri() && address.protocol === 'ws:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname) && address.pathname === '/ws' &&
      [...address.searchParams.keys()].join() === 'clientId') {
    const events = new Channel<string | null>();
    let closed = false;
    events.onmessage = message => {
      if (closed) return;
      if (message === null) { closed = true; callbacks.close(); }
      else callbacks.message(message);
    };
    const id = await invoke<string>('open_comfy_progress', { source: url, events });
    if (closed) throw new Error('ComfyUI progress stream closed');
    return { close() {
      if (closed) return;
      closed = true;
      void invoke('close_comfy_progress', { id }).catch(() => undefined);
    } };
  }
  return new Promise<{ close(): void }>((resolve, reject) => {
    const socket = new WebSocket(url);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true; socket.close(); reject(new Error('WebSocket connection timeout'));
    }, 1500);
    socket.onopen = () => { settled = true; clearTimeout(timer); resolve({ close: () => socket.close() }); };
    socket.onmessage = (event) => { if (typeof event.data === 'string') callbacks.message(event.data); };
    socket.onerror = () => {
      clearTimeout(timer);
      if (!settled) { settled = true; socket.close(); reject(new Error('WebSocket connection unavailable')); }
      else callbacks.error();
    };
    socket.onclose = () => {
      clearTimeout(timer);
      if (!settled) { settled = true; reject(new Error('WebSocket closed before connection')); }
      callbacks.close();
    };
  });
};
