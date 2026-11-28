import { atom, react } from 'tldraw'

import { api, setCloud, setTarget } from './comfy'
import { resultsAtom } from './jobs'
import { notify } from './notices'
import { onComfyEvent, onReconnect } from './ws'
import { t } from './i18n'

export interface AskOption { id: string; label: string; description?: string }
export interface BotBlock {
  type: string
  text?: string
  name?: string
  input?: Record<string, any>
  id?: string
  status?: string
  duration_ms?: number
  url?: string
  shape?: string
  level?: string
  ask_id?: string
  prompt?: string
  options?: AskOption[]
  min_selections?: number
  max_selections?: number
  allow_other?: boolean
  kind?: string
  selected?: string[]
  other_text?: string
  label?: string
  holder?: string
  srcs?: string[]
  error?: string
  detail?: Record<string, any>
}
export interface BotUsage { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cost_usd?: number }
export interface BotMessage { id: string; chat_id: string; parent_id: string | null; role: 'user' | 'assistant'; blocks: BotBlock[]; status: string; usage: BotUsage | null; created_at: number }
export interface BotChat { id: string; user: string; project: string; title: string; provider: string; run_mode: 'auto' | 'ask'; pinned: boolean; archived: boolean; busy?: boolean; created_at: number; updated_at: number }
export interface ModelOption { value: string; label: string; group: string }
export interface ProviderInfo { installed?: boolean; chat_supported?: boolean; probe?: string; id: string; label: string; available: boolean; version: string; detail: string; logged_in: boolean | null; stateful: boolean; attachments: boolean; reference_context?: boolean; branch: boolean; models: string[]; model_options?: ModelOption[] }
export type BotSettings = Record<string, string | boolean | number>
export interface BotConfiguration { enabled: boolean; user: string; providers: ProviderInfo[]; settings?: BotSettings; mcp_enabled?: boolean; agent_enabled?: boolean; connection_ready?: boolean; agent_ready?: boolean; selected_provider?: string; default_agent?: string; scope?: string; diagnostics?: { setting?: string; code?: string; message?: string }[] }

export const TOOL_LABELS: Record<string, string> = {
  ToolSearch: t('bot.findTools'),
  tool_search: t('bot.findTools'),
  server_info: t('bot.checkStatus'),
  get_canvas: t('bot.viewCanvas'),
  view_canvas: t('bot.lookAtCanvas'),
  view_video: t('bot.watchVideo'),
  list_models: t('bot.viewModels'),
  brand_kits: t('bot.viewBrandKit'),
  generate_image: t('bot.generateImage'),
  generate_video: t('bot.generateVideo'),
  edit_image: t('bot.editImage'),
  animate_image: t('common.animateImage'),
  upscale_image: t('common.upscale'),
  remove_background: t('common.removeBackground'),
  expand_image: t('bot.expandImage'),
  split_layers: t('common.splitLayers'),
  change_angle: t('common.multiAngle'),
  replace_text: t('common.editText'),
  edit_region: t('common.inpaint'),
  erase_region: t('common.eraser'),
  move_object: t('common.moveObject'),
  style_transfer: t('common.styleTransfer'),
  vectorize_image: t('imageToolbar.vectorize'),
  extend_video: t('common.extendVideo'),
  upscale_video: t('actions.upscaleVideo'),
  remove_video_background: t('common.removeBackground'),
  generate_music: t('audio.music'),
  generate_sound_effect: t('audio.soundEffect'),
  text_to_speech: t('audio.voiceover'),
  edit_elements: t('imageToolbar.editElements'),
  create_mockup: t('mockup.title'),
  place_design: t('mockup.design'),
  image_to_3d: t('imageToolbar.imageTo3d'),
  wait_generation: t('bot.waitForResults'),
  place_html: t('bot.placeWebPage'),
  create_slides: t('bot.createPpt'),
  add_text: t('bot.addText'),
  add_shape: t('bot.addShape'),
  create_frame: t('bot.createArtboard'),
  update_shapes: t('bot.adjustElements'),
  delete_shapes: t('bot.deleteElements'),
  focus: t('bot.locateElements'),
  memory: t('common.memory'),
  skill: t('bot.skill'),
  custom_workflow: t('customWorkflows.title'),
  ask_user: t('bot.askYou'),
  update_plan: t('bot.plan'),
}

export const toolName = (name = '') => name.replace(/^mcp__\w+__/, '')
export const toolLabel = (name?: string) => TOOL_LABELS[toolName(name)] ?? toolName(name)

export const providersAtom = atom<ProviderInfo[]>('bot providers', [])
export const botConfigurationAtom = atom<BotConfiguration | null>('saved Agent configuration and detection', null)
export const botEnabledAtom = atom<boolean | null>('bot enabled', null)
export const settingsAtom = atom<BotSettings>('bot settings', {})
export const chatsAtom = atom<BotChat[]>('bot chats', [])
export const chatIdAtom = atom<string | null>('bot chat id', null)
export const messagesAtom = atom<BotMessage[]>('bot messages', [])
export const newProviderAtom = atom<string>('bot new provider', 'dsh-workbench')
export const dshSyncAtom = atom<{ source: string; error?: string; limited?: boolean } | null>('DSH native history synchronization', null)
export const dshSessionAtom = atom<{ chatId: string; projectId: string; newSession: boolean } | null>('DSH project assistant session', null)

let project = ''
let me = ''
let chatReadEpoch = 0
let configurationReadEpoch = 0
const chatActivity = new Map<string, number>()

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await api(path, init)
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? `${path} failed: ${res.status}`)
  return body as T
}

const send = (body: unknown, method = 'POST'): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export async function loadProviders() {
  const epoch = ++configurationReadEpoch
  const status = await json<BotConfiguration>('/comfyart/bot/status', { cache: 'no-store' })
  if (epoch !== configurationReadEpoch) return
  me = status.user
  if (status.settings) applySettings(status.settings)
  botConfigurationAtom.set(status)
  botEnabledAtom.set(status.enabled)
  providersAtom.set(status.providers)
}

/** Read a draft through the original configuration seam without saving or activating it. */
export async function probeSettings(settings: BotSettings): Promise<BotConfiguration> {
  return json<BotConfiguration>('/comfyart/bot/probe', send({ settings }))
}

function applySettings(settings: BotSettings) {
  setCloud(settings['generation-backend'] === 'cloud')
  setTarget(String(settings['generation-target'] ?? 'auto'))
  settingsAtom.set(settings)
  if (!currentChat()) newProviderAtom.set(String(settings['bot-provider'] || DSH_PROVIDER))
}

export async function loadSettings() {
  applySettings(await json<BotSettings>('/comfyart/settings'))
}

export async function saveSettings(patch: BotSettings) {
  configurationReadEpoch++
  applySettings(await json<BotSettings>('/comfyart/settings', send(patch, 'PUT')))
  await loadProviders()
  if (typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') window.dispatchEvent(new CustomEvent('cocanvas-configuration-changed'))
}

export const DSH_PROVIDER = 'dsh-workbench'

export function defaultProvider(): string {
  // A failed connection probe is not a request to switch the user's assistant.
  return String(settingsAtom.get()['bot-provider'] || DSH_PROVIDER)
}

export const currentChat = () => chatsAtom.get().find((c) => c.id === chatIdAtom.get()) ?? null
export const busy = () => !!currentChat()?.busy
export const getBotProjectId = () => project
export const selectedProviderId = () => currentChat()?.provider || newProviderAtom.get() || defaultProvider()
export const selectedProvider = () => providersAtom.get().find(p => p.id === selectedProviderId()) ?? null

/** Canvas references are supported independently from binary/native attachments. */
export function canAttach(provider = selectedProvider()): boolean {
  return !!(provider?.attachments || provider?.reference_context)
}
export function providerReferenceContextOnly(provider = selectedProvider()): boolean {
  return !!provider?.reference_context && !provider.attachments
}
export interface DshNativeSkill { name: string; description?: string; [key: string]: unknown }
export interface DshNativeSkillCatalog { source: 'dsh-native'; session_id?: string; skills: DshNativeSkill[] }

/** DSH's native Skill inventory stays separate from ComfyArt's flattened instruction packs. */
export async function loadDshProjectSkills(chatId: string, expectedProject = project): Promise<DshNativeSkillCatalog> {
  if (!chatId || expectedProject !== project) throw new Error('当前项目会话已变化，请重新打开 DSH 项目助手。')
  requireDshConnection()
  const body = await json<DshNativeSkillCatalog & { error?: string }>(`/comfyart/bot/chats/${chatId}/skills`, { cache: 'no-store' })
  if (body.error) throw new Error(body.error)
  if (body.source !== 'dsh-native' || !Array.isArray(body.skills) || body.skills.some(skill => typeof skill?.name !== 'string' || !skill.name)) throw new Error('DSH 原生技能目录未就绪；未切换到 ComfyArt 精简技能。')
  return { source: 'dsh-native', session_id: body.session_id, skills: body.skills }
}

export const REFERENCE_CONTEXT_NOTICE = '画布引用仅传递名称、shape ID 和 URL 元数据，不是二进制附件。助手需用项目 MCP view_canvas / view_video 查看素材。'

export function dshConnectionIssue(): string | null {
  if (botEnabledAtom.get() === false) return '项目助手尚未启用，请在原 Agent 设置中启用 MCP 与 Agent 并保存。'
  const provider = providersAtom.get().find((p) => p.id === DSH_PROVIDER)
  if (!provider?.available) return 'DSH 连接模块未就绪，请检查项目助手连接；此次任务未发送。' + (provider?.detail ? ' ' + provider.detail : '')
  const config = botConfigurationAtom.get()
  const modelIssue = config?.selected_provider === DSH_PROVIDER && config.diagnostics?.find(d => d.code === 'stale_model')
  if (modelIssue) return '当前模型不在 DSH 检测目录中，请在 Agent 设置重新选择；不会静默换模型。'
  return null
}

function requireDshConnection() {
  const issue = dshConnectionIssue()
  if (issue) throw new Error(issue)
}

let dshChatOpening: { projectId: string; promise: Promise<BotChat> } | null = null

/** Reuse this project's DSH chat without rewriting any other provider's history. */
export async function ensureDshProjectChat(expectedProject = project): Promise<BotChat> {
  if (!expectedProject || expectedProject !== project) throw new Error('当前项目已变化，请重新发起任务。')
  newProviderAtom.set(DSH_PROVIDER)
  requireDshConnection()
  const current = currentChat()
  if (current?.project === expectedProject && current.provider === DSH_PROVIDER && current.archived) throw new Error('当前 DSH 会话已归档，请先恢复，或明确新建对话。')
  if (current?.project === expectedProject && current.provider === DSH_PROVIDER && !current.archived) return current
  if (dshChatOpening?.projectId === expectedProject) return dshChatOpening.promise
  const promise = (async () => {
    const existing = chatsAtom.get().filter((c) => c.project === expectedProject && c.provider === DSH_PROVIDER && !c.archived).sort((a, b) => b.updated_at - a.updated_at)[0]
    if (existing) {
      await openChat(existing.id)
      if (project !== expectedProject) throw new Error('当前项目已变化，请重新发起任务。')
      const opened = currentChat()
      if (!opened || opened.id !== existing.id || opened.provider !== DSH_PROVIDER || opened.project !== expectedProject) throw new Error('项目助手会话不匹配，请重新打开 DSH 项目助手。')
      dshSessionAtom.set({ chatId: opened.id, projectId: expectedProject, newSession: false })
      return opened
    }
    const { chat } = await json<{ chat: BotChat }>('/comfyart/bot/chats', send({ project: expectedProject, provider: DSH_PROVIDER }))
    if (project !== expectedProject) throw new Error('当前项目已变化，请重新发起任务。')
    if (chat.provider !== DSH_PROVIDER || chat.project !== expectedProject) throw new Error('项目助手会话不匹配，请检查 DSH 连接。')
    upsertChat(chat)
    chatIdAtom.set(chat.id)
    messagesAtom.set([])
    dshSessionAtom.set({ chatId: chat.id, projectId: expectedProject, newSession: true })
    return chat
  })()
  dshChatOpening = { projectId: expectedProject, promise }
  try { return await promise } finally { if (dshChatOpening?.promise === promise) dshChatOpening = null }
}

export async function loadChats() {
  const requestedProject = project
  const activity = new Map(chatActivity)
  const result = await json<{ chats: BotChat[] }>(`/comfyart/bot/chats?project=${encodeURIComponent(requestedProject)}&archived=1`)
  if (project !== requestedProject) return
  const live = new Map(chatsAtom.get().map(chat => [chat.id, chat]))
  chatsAtom.set(result.chats.map(chat => (chatActivity.get(chat.id) ?? 0) !== (activity.get(chat.id) ?? 0) ? live.get(chat.id) ?? chat : chat))
}

export async function openChat(id: string | null) {
  const epoch = ++chatReadEpoch
  const version = id ? chatActivity.get(id) ?? 0 : 0
  chatIdAtom.set(id)
  if (!id) { dshSyncAtom.set(null); return messagesAtom.set([]) }
  const { chat, messages, native_sync } = await json<{ chat: BotChat; messages: BotMessage[]; native_sync?: { source: string; error?: string; limited?: boolean } }>(`/comfyart/bot/chats/${id}`)
  if (epoch !== chatReadEpoch || chatIdAtom.get() !== id || chat.project !== project || (chatActivity.get(id) ?? 0) !== version) return
  upsertChat(chat)
  dshSyncAtom.set(native_sync ?? null)
  messagesAtom.set(messages)
}

function upsertChat(chat: BotChat) {
  if (chat.project !== project || chat.user !== me) return
  const list = chatsAtom.get()
  chatsAtom.set(list.some((c) => c.id === chat.id) ? list.map((c) => (c.id === chat.id ? { ...c, ...chat } : c)) : [chat, ...list])
}

async function ensureChat(): Promise<BotChat> {
  const current = currentChat()
  if (current?.project === project) return current
  const provider = newProviderAtom.get() || defaultProvider()
  if (provider === DSH_PROVIDER) requireDshConnection()
  if (!provider) throw new Error(t('bot.noAgentAvailableConfigureOne'))
  const { chat } = await json<{ chat: BotChat }>('/comfyart/bot/chats', send({ project, provider }))
  upsertChat(chat)
  chatIdAtom.set(chat.id)
  messagesAtom.set([])
  return chat
}

export interface SendInput { text: string; refs: { id: string; src: string; name: string; kind: 'image' | 'video' | 'audio'; transcript?: string }[]; docs: { src: string; name: string }[]; kits: { name: string; description: string; images: string[] }[]; skill?: string; memory?: string; context?: string }

export async function sendMessage(input: SendInput, target?: { chatId: string; projectId: string; provider?: string }) {
  const chat = target ? chatsAtom.get().find((c) => c.id === target.chatId && c.project === target.projectId) : await ensureChat()
  if (!chat || chat.project !== project || (target && target.projectId !== project)) throw new Error('当前项目会话已变化，请重新发起任务。')
  if (target?.provider && chat.provider !== target.provider) throw new Error('项目助手会话不匹配；此次任务未发送。')
  if (chat.archived) throw new Error('此会话已归档，请先显式恢复后继续。')
  if (chat.provider === DSH_PROVIDER) requireDshConnection()
  await json(`/comfyart/bot/chats/${chat.id}/send`, send(input))
}

export async function logDirect(text: string, blocks: BotBlock[]) {
  const chat = await ensureChat()
  await json(`/comfyart/bot/chats/${chat.id}/log`, send({ text, blocks }))
}

export async function stopTurn() {
  const chat = currentChat()
  if (chat?.busy) await json(`/comfyart/bot/chats/${chat.id}/stop`, { method: 'POST' })
}

export async function answerAsk(askId: string, selected: string[], other: string) {
  const chat = currentChat()
  if (chat) await json(`/comfyart/bot/chats/${chat.id}/asks/${askId}/answer`, send({ selected, other_text: other }))
}

export async function updateChat(id: string, patch: Partial<Pick<BotChat, 'title' | 'run_mode' | 'pinned' | 'archived'>>) {
  upsertChat((await json<{ chat: BotChat }>(`/comfyart/bot/chats/${id}`, send(patch, 'PATCH'))).chat)
}

export async function deleteChat(id: string) {
  await json(`/comfyart/bot/chats/${id}`, { method: 'DELETE' })
  chatsAtom.set(chatsAtom.get().filter((c) => c.id !== id))
  if (chatIdAtom.get() === id) await openChat(null)
}

export async function branchFrom(messageId: string) {
  const chat = currentChat()
  if (!chat) return
  const { chat: branch, messages } = await json<{ chat: BotChat; messages: BotMessage[] }>(`/comfyart/bot/chats/${chat.id}/branch`, send({ message_id: messageId }))
  upsertChat(branch)
  chatIdAtom.set(branch.id)
  messagesAtom.set(messages)
}

function patchMessages(chatId: string, messageId: string, fn: (m: BotMessage) => BotMessage) {
  if (chatIdAtom.get() !== chatId) return
  messagesAtom.set(messagesAtom.get().map((m) => (m.id === messageId ? fn(m) : m)))
}

function appendBlock(m: BotMessage, block: BotBlock): BotMessage {
  return { ...m, blocks: [...m.blocks, block] }
}

export function outputsOf(blocks: BotBlock[]): string[] {
  const urls: string[] = []
  for (const b of blocks) {
    if (b.type === 'task') urls.push(...(b.srcs ?? []))
    if (b.type === 'tool_result' && toolName(b.name) === 'wait_generation') urls.push(...(b.text?.match(/\/api\/view\?[^"\s\\]*type=\w+/g) ?? []))
  }
  return [...new Set(urls)]
}

const reducers: Record<string, (e: any) => void> = {
  chat_created: (e) => upsertChat(e.chat),
  chat_updated: (e) => upsertChat(e.chat),
  chat_deleted: (e) => {
    chatsAtom.set(chatsAtom.get().filter((c) => c.id !== e.chat_id))
    if (chatIdAtom.get() === e.chat_id) void openChat(null)
  },
  messages_logged: (e) => {
    if (chatIdAtom.get() === e.chat_id) messagesAtom.set([...messagesAtom.get(), ...e.messages])
  },
  message_queued: (e) => {
    if (chatIdAtom.get() === e.chat_id) messagesAtom.set([...messagesAtom.get(), e.user_message])
  },
  turn_start: (e) => {
    chatsAtom.set(chatsAtom.get().map((c) => (c.id === e.chat_id ? { ...c, busy: true } : c)))
    if (chatIdAtom.get() !== e.chat_id) return
    const rest = messagesAtom.get().filter((m) => m.id !== e.user_message.id)
    messagesAtom.set([...rest, e.user_message, e.assistant_message])
  },
  turn_delta: (e) => patchMessages(e.chat_id, e.message_id, (m) => {
    const last = m.blocks.at(-1)
    return last?.type === 'text' ? { ...m, blocks: [...m.blocks.slice(0, -1), { ...last, text: (last.text ?? '') + e.text }] } : appendBlock(m, { type: 'text', text: e.text })
  }),
  turn_thinking: (e) => patchMessages(e.chat_id, e.message_id, (m) => {
    const last = m.blocks.at(-1)
    return last?.type === 'thinking' ? { ...m, blocks: [...m.blocks.slice(0, -1), { ...last, text: (last.text ?? '') + e.text }] } : appendBlock(m, { type: 'thinking', text: e.text })
  }),
  turn_tool_use: (e) => patchMessages(e.chat_id, e.message_id, (m) => appendBlock(m, { type: 'tool_use', name: e.name, input: e.input, id: e.id })),
  turn_tool_result: (e) => patchMessages(e.chat_id, e.message_id, (m) => appendBlock(m, { type: 'tool_result', name: e.name, text: e.text, status: e.status, id: e.id, duration_ms: e.duration_ms })),
  turn_ask: (e) => {
    patchMessages(e.chat_id, e.message_id, (m) => appendBlock(m, { type: 'ask', status: 'pending', ...e }))
    if (chatsAtom.get().some((c) => c.id === e.chat_id)) void notify({ kind: 'suggestion', title: t('bot.agentIsWaitingForYour'), body: e.prompt, chat: e.chat_id })
  },
  turn_ask_resolved: (e) => patchMessages(e.chat_id, e.message_id, (m) => ({
    ...m, blocks: m.blocks.map((b) => (b.type === 'ask' && b.ask_id === e.ask_id ? { ...b, status: e.status, selected: e.selected ?? b.selected, other_text: e.other_text ?? b.other_text } : b)),
  })),
  turn_done: (e) => {
    const chat = chatsAtom.get().find((c) => c.id === e.chat_id)
    chatsAtom.set(chatsAtom.get().map((c) => (c.id === e.chat_id ? { ...c, busy: false, ...(e.title ? { title: e.title } : {}) } : c)))
    if (chatIdAtom.get() === e.chat_id) void openChat(e.chat_id)
    if (!chat || e.status === 'aborted') return
    const message = messagesAtom.get().find((m) => m.id === e.message_id)
    const text = message?.blocks.filter((b) => b.type === 'text').map((b) => b.text).join('').trim()
    void notify({
      kind: 'task',
      title: e.status === 'error' ? t('bot.agentFailed', e.title || chat.title || t('botCommands.chat')) : t('bot.agentDone', e.title || chat.title || t('botCommands.chat')),
      body: e.error || text?.slice(0, 200) || undefined,
      chat: e.chat_id,
      srcs: message ? outputsOf(message.blocks).slice(0, 4) : undefined,
    })
  },
}

function watchDirectTasks() {
  return react('direct tasks', () => {
    const results = resultsAtom.get()
    for (const m of messagesAtom.get()) {
      const pending = m.blocks.filter((b) => b.type === 'task' && !b.srcs && !b.error && b.holder && results[b.holder])
      if (!pending.length) continue
      const blocks = m.blocks.map((b) => (pending.includes(b) ? { ...b, srcs: results[b.holder!].srcs, ...(results[b.holder!].error ? { error: results[b.holder!].error } : {}) } : b))
      void api(`/comfyart/bot/chats/${m.chat_id}/messages/${m.id}`, send({ blocks }, 'PATCH'))
      patchMessages(m.chat_id, m.id, () => ({ ...m, blocks }))
    }
  })
}

export async function refreshBot() {
  await loadProviders()
  if (!botConfigurationAtom.get()?.settings) await loadSettings()
  if (botEnabledAtom.get() && project) await loadChats()
  else chatsAtom.set([])
}

export function startBot(projectId: string, isStale: () => boolean) {
  if (project !== projectId) {
    chatIdAtom.set(null)
    messagesAtom.set([])
    chatsAtom.set([])
    dshSessionAtom.set(null)
    dshSyncAtom.set(null)
    chatActivity.clear()
    chatReadEpoch++
    newProviderAtom.set(DSH_PROVIDER)
  }
  project = projectId
  void refreshBot()
  const stops = [
    onComfyEvent('comfyart-bot', (e: { event: string; chat_id?: string; chat?: BotChat }) => {
      if (!isStale()) {
        const id = e.chat_id ?? e.chat?.id
        if (id) chatActivity.set(id, (chatActivity.get(id) ?? 0) + 1)
        reducers[e.event]?.(e)
      }
    }),
    watchDirectTasks(),
    onReconnect(() => {
      if (isStale() || !botEnabledAtom.get()) return
      void loadChats().then(() => openChat(chatIdAtom.get()))
    }),
  ]
  return () => stops.forEach((stop) => stop())
}
