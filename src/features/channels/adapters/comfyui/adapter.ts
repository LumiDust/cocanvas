import { assembleQwenStoryboard } from './qwenStoryboard';
import type { ChannelAdapter, ChannelError, JobInput, JobRef, JsonValue, Output, PollResult, SubmitResult } from '../../runtime/types';
import { detectComfyUIBindings, type ComfyUIBindings } from './bindings';
import { parseComfyUIProgress, type ComfyUIProgress } from './progress';
import { applyComfyUIAuth, comfyUIHistoryUrl, comfyUIViewUrl, comfyUIWebSocketUrl, resolveComfyUIUrls, type ComfyUIAuth, type ComfyUIAuthConfig, type ComfyUIResolvedUrls } from './url';
import { asRecord, cloneWorkflow, historyError, nonemptyString, outputFile, safeKey, setInput, uploadedImageName, videoSlots, type ComfyUIWorkflow } from './workflow';
import { stockVideoUpscale } from './stockVideoUpscale';

export interface ComfyUIConfig {
  baseUrl: string;
  workflow: unknown;
  bindings?: ComfyUIBindings & { loras?: ComfyUILoraSlot[] };
  outputNodeIds?: string[];
  auth?: ComfyUIAuthConfig;
  comfyOrgKeyRequired?: boolean;
  mediaKind?: JobRef['kind'];
}
export interface ComfyUILoraSlot {
  nodeId: string;
  nameInput: string;
  strengthInput?: string;
  capability?: string;
}
export interface ComfyUIJobSnapshot {
  workflow: ComfyUIWorkflow;
  bindings: ComfyUIBindings;
  loras?: ComfyUILoraSlot[];
  outputNodeIds?: string[];
  urls: ComfyUIResolvedUrls;
  auth: ComfyUIAuthConfig;
  comfyOrgKeyRequired: boolean;
  mediaKind: JobRef['kind'];
}
export interface ComfyUIHttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: { mode: 'json'; json: unknown } | { mode: 'multipart'; fields: { name: string; value: string }[]; files: { name: string; file: JobRef }[] };
  signal?: AbortSignal;
}
export interface ComfyUIDependencies {
  http(request: ComfyUIHttpRequest): Promise<{ status: number; body: unknown }>;
  getSecrets(channelId: string): Promise<{ apiKey?: string; comfyOrgKey?: string }>;
  ws?(url: string, callbacks: { message(data: unknown): void; close(): void; error(): void }, headers: Record<string, string>): { close(): void } | Promise<{ close(): void }>;
  onProgress?(jobId: string, progress: ComfyUIProgress | null): void;
}

export interface ComfyUIAdapter extends ChannelAdapter {
  dispose(jobId: string): void;
  poll(job: JobInput, taskId: string, signal?: AbortSignal, forceHistory?: boolean): Promise<PollResult>;
  lastActivity(jobId: string): number | undefined;
  isQueued(job: JobInput, taskId: string, signal?: AbortSignal): Promise<boolean>;
}

/** Call before persisting the job. No credential values enter the snapshot. */
export function createComfyUIJob(job: JobInput, config: ComfyUIConfig): JobInput {
  const workflow = cloneWorkflow(config.workflow);
  const detected = detectComfyUIBindings(workflow, job.refs.filter(ref => ref.kind === 'image').length);
  const bindings: ComfyUIBindings = {};
  for (const [parameter, detection] of Object.entries(detected)) {
    if (detection.binding) bindings[parameter as keyof ComfyUIBindings] = detection.binding;
  }
  if (job.operation === 'video.generate') {
    videoSlots(workflow).forEach(({ nodeId, input }, i) => { bindings[`video${i + 1}`] = { nodeId, input }; });
  }
  // Snapshot bindings contain only scalar input mappings. LoRA slots have their own array.
  const { loras: loraSlots, ...inputBindings } = config.bindings ?? {};
  Object.assign(bindings, inputBindings);
  const auth: ComfyUIAuthConfig = config.auth?.mode === 'header' || config.auth?.mode === 'query'
    ? { mode: config.auth.mode, name: config.auth.name } : { mode: config.auth?.mode ?? 'none' };
  const snapshot: ComfyUIJobSnapshot = {
    workflow, bindings, urls: resolveComfyUIUrls(config.baseUrl), auth,
    ...(loraSlots?.length ? { loras: loraSlots.map((slot) => ({ ...slot })) } : {}),
    ...(config.outputNodeIds ? { outputNodeIds: [...config.outputNodeIds] } : {}),
    comfyOrgKeyRequired: config.comfyOrgKeyRequired === true, mediaKind: config.mediaKind ?? (job.operation === 'video.generate' ? 'video' : job.operation === 'audio.generate' ? 'audio' : 'image'),
  };
  return { ...job, params: { ...job.params, comfyuiSnapshot: JSON.parse(JSON.stringify(snapshot)) as JsonValue } };
}

function readSnapshot(job: JobInput): ComfyUIJobSnapshot {
  const value = asRecord(job.params.comfyuiSnapshot);
  const urls = asRecord(value?.urls);
  const auth = asRecord(value?.auth);
  if (!value || !urls || !auth || !['none', 'bearer', 'header', 'query'].includes(String(auth.mode))) throw new Error('任务缺少 ComfyUI 工作流快照，请重新提交。');
  for (const name of ['base', 'prompt', 'history', 'view', 'ws', 'objectInfo', 'systemStats', 'upload']) {
    if (typeof urls[name] !== 'string') throw new Error('ComfyUI 地址快照无效。');
  }
  const snapshot = { ...value, workflow: cloneWorkflow(value.workflow) } as unknown as ComfyUIJobSnapshot;
  if (!asRecord(value.bindings)) throw new Error('ComfyUI 绑定快照无效。');
  if (!['image', 'video', 'audio'].includes(snapshot.mediaKind)) throw new Error('ComfyUI 输出类型无效。');
  return snapshot;
}

function channelError(message: string, status?: number): ChannelError {
  const category = status === 401 || status === 403 ? 'auth'
    : status === 404 ? 'not_found' : status === 413 ? 'too_large' : status === 429 ? 'rate_limit'
    : status !== undefined && (status >= 500 || status < 400) ? 'upstream' : status !== undefined ? 'validation' : 'network';
  return { category, message, ...(status === undefined ? {} : { status }), retryable: category === 'network' || category === 'upstream' || category === 'rate_limit' };
}

function patchWorkflow(snapshot: ComfyUIJobSnapshot, job: JobInput, uploadedNames: string[]): ComfyUIWorkflow {
  const workflow = cloneWorkflow(snapshot.workflow);
  const stock = snapshot.mediaKind === 'video' && stockVideoUpscale(workflow);
  if (stock) {
    if (job.operation !== 'video.generate' || job.count !== 1 || job.prompt.trim() ||
      job.refs.length !== 1 || job.refs[0].kind !== 'video' || uploadedNames.length !== 1 || !uploadedNames[0]?.trim())
      throw new Error('此视频超分工作流只接受一段画布视频，不使用提示词。');
    if (snapshot.loras?.length || Object.entries(snapshot.bindings).some(([name, binding]) =>
      binding && !(name === 'video1' && binding.nodeId === stock.input && binding.input === 'file')
      && !(name === 'output' && binding.nodeId === stock.output && binding.input === '$output')) ||
      (snapshot.outputNodeIds?.length && (snapshot.outputNodeIds.length !== 1 || snapshot.outputNodeIds[0] !== stock.output)))
      throw new Error('视频超分工作流的固定输入输出不能改绑。');
    setInput(workflow, { nodeId: stock.input, input: 'file' }, uploadedNames[0]);
    return workflow;
  }
  if (!snapshot.bindings.prompt) throw new Error('请选择 ComfyUI 提示词节点及其输入字段。');
  const uploads = new Map<string, string>();
  const counts = { image: 0, video: 0 };
  job.refs.forEach((ref, index) => {
    if (ref.kind !== 'image' && ref.kind !== 'video') throw new Error('ComfyUI 暂不支持此参考素材类型。');
    const key = `${ref.kind}${++counts[ref.kind]}` as const;
    if (!snapshot.bindings[key]) throw new Error(`请选择 ComfyUI ${ref.kind === 'video' ? '参考视频' : '参考图'} ${counts[ref.kind]} 的输入字段。`);
    uploads.set(key, uploadedNames[index]);
  });
  for (const [parameter, binding] of Object.entries(snapshot.bindings)) {
    if (!binding || parameter === 'loras') continue;
    if (!safeKey(binding.nodeId) || !Object.prototype.hasOwnProperty.call(workflow, binding.nodeId)) throw new Error(`ComfyUI 绑定节点 ${binding.nodeId} 不存在。`);
    if (parameter === 'output') continue;

    const triggers = Array.isArray(job.params.loraTriggers) ? job.params.loraTriggers.filter((word): word is string => typeof word === 'string' && !job.prompt.includes(word)) : [];
    const promptText = triggers.length ? triggers.join(', ') + ', ' + job.prompt : job.prompt;
    const value = parameter === 'prompt' ? promptText : /^(image|video)\d+$/.test(parameter) ? uploads.get(parameter) : job.params[parameter];
    // Validate all configured bindings before uploads, even if a value is unused.
    const inputs = asRecord(workflow[binding.nodeId].inputs);
    if (!inputs || !safeKey(binding.input) || !Object.prototype.hasOwnProperty.call(inputs, binding.input)) throw new Error(`ComfyUI 节点 ${binding.nodeId} 没有输入字段 ${binding.input}。`);
    if (value !== undefined) setInput(workflow, binding, value);
  }
  const selections = asRecord(job.params.loras) ?? {};
  for (const slot of snapshot.loras ?? []) {
    const selection = selections[slot.capability ?? slot.nodeId] as { name?: unknown; strength?: unknown } | undefined;
    if (!selection || typeof selection.name !== 'string' || !selection.name.trim()) continue;
    const node = workflow[slot.nodeId];
    if (!node) throw new Error(`ComfyUI LoRA 节点 ${slot.nodeId} 不存在。`);
    const inputs = asRecord(node.inputs) ?? {};
    inputs[slot.nameInput] = selection.name.trim();
    if (slot.strengthInput && typeof selection.strength === 'number') inputs[slot.strengthInput] = Math.min(2, Math.max(0, selection.strength));
    node.inputs = inputs;
  }
  if (snapshot.mediaKind === 'video' && videoSlots(workflow).some(slot => slot.required))
    throw new Error('请连接画布参考视频。');
  if (snapshot.mediaKind === 'image') assembleQwenStoryboard(workflow);
  return workflow;
}

/** Secrets are resolved at execution time, independently of persisted configuration. */
export function createComfyUIAdapter(dependencies: ComfyUIDependencies): ComfyUIAdapter {
  const sessions = new Map<string, { socket: { close(): void }; token: symbol; progress?: ComfyUIProgress; updatedAt?: number; taskId?: string }>();
  const pendingSockets = new Map<string, symbol>();
  const attempted = new Set<string>();
  const stop = (jobId: string) => {
    const session = sessions.get(jobId);
    sessions.delete(jobId);
    pendingSockets.delete(jobId);
    session?.socket.close();
    dependencies.onProgress?.(jobId, null);
  };
  const credentials = async (job: JobInput, snapshot: ComfyUIJobSnapshot, submitting = false): Promise<{ auth: ComfyUIAuth; comfyOrgKey?: string }> => {
    const secrets = await dependencies.getSecrets(job.channelId);
    if (submitting && snapshot.comfyOrgKeyRequired && !secrets.comfyOrgKey) throw new Error('请配置 Comfy 账号 API Key。');
    const auth: ComfyUIAuth = snapshot.auth.mode === 'none' ? { mode: 'none' }
      : snapshot.auth.mode === 'bearer' ? { mode: 'bearer', value: secrets.apiKey ?? '' }
      : { mode: snapshot.auth.mode, name: 'name' in snapshot.auth ? snapshot.auth.name : '', value: secrets.apiKey ?? '' };
    return { auth, comfyOrgKey: snapshot.comfyOrgKeyRequired ? secrets.comfyOrgKey : undefined };
  };
  const connect = async (job: JobInput, snapshot: ComfyUIJobSnapshot, auth: ComfyUIAuth, taskId?: string, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (!dependencies.ws || attempted.has(job.jobId)) return;
    attempted.add(job.jobId);
    const token = Symbol(job.jobId);
    pendingSockets.set(job.jobId, token);
    const abort = () => stop(job.jobId);
    signal?.addEventListener('abort', abort, { once: true });
    const wsAuth = applyComfyUIAuth(comfyUIWebSocketUrl(snapshot.urls, job.jobId), auth);
    try {
      const socket = await dependencies.ws(wsAuth.url, {
        message(data) {
          const session = sessions.get(job.jobId);
          const progress = parseComfyUIProgress(data);
          if (session?.token !== token || !session.taskId || !progress || progress.type === 'status'
              || progress.promptId !== session.taskId) return;
          const previous = session.progress;
          const changed = progress.currentNode !== undefined && previous?.currentNode !== progress.currentNode;
          const next = changed || !previous ? progress : { ...previous, ...progress };
          if (previous && !changed && previous.type === next.type && previous.step === next.step &&
              previous.totalSteps === next.totalSteps && previous.completed === next.completed && previous.error === next.error) return;
          session.progress = next;
          // Only activity on this prompt can extend its idle deadline.
          if (changed || !previous || next.type === 'executed' || (next.step ?? 0) > (previous.step ?? 0))
            session.updatedAt = Date.now();
          dependencies.onProgress?.(job.jobId, session.progress);
        },
        close() { if (sessions.get(job.jobId)?.token === token || pendingSockets.get(job.jobId) === token) stop(job.jobId); },
        error() { if (sessions.get(job.jobId)?.token === token || pendingSockets.get(job.jobId) === token) stop(job.jobId); },
      }, wsAuth.headers);
      if (pendingSockets.get(job.jobId) !== token || signal?.aborted) { socket.close(); return; }
      pendingSockets.delete(job.jobId);
      sessions.set(job.jobId, { socket, token, taskId });
    } catch { if (pendingSockets.get(job.jobId) === token) { pendingSockets.delete(job.jobId); dependencies.onProgress?.(job.jobId, null); } }
    finally { signal?.removeEventListener('abort', abort); }
  };
  return {
    dispose(jobId) { stop(jobId); attempted.delete(jobId); },
    lastActivity(jobId) { return sessions.get(jobId)?.updatedAt; },
    async isQueued(job, taskId, signal) {
      const snapshot = readSnapshot(job);
      const { auth } = await credentials(job, snapshot);
      const response = await dependencies.http({
        method: 'GET', ...applyComfyUIAuth(snapshot.urls.base + '/queue', auth), signal,
      });
      if (response.status !== 200) return false;
      const queue = asRecord(response.body);
      return ['queue_running', 'queue_pending'].some(key => {
        const entries = queue?.[key];
        return Array.isArray(entries) && entries.some(row => Array.isArray(row) && row[1] === taskId);
      });
    },
    async submit(job, signal): Promise<SubmitResult> {
      let promptSent = false;
      let networkStarted = false;
      try {
        signal?.throwIfAborted();
        const snapshot = readSnapshot(job);
        patchWorkflow(snapshot, job, job.refs.map((_, index) => `reference-${index}.png`));
        const { auth, comfyOrgKey } = await credentials(job, snapshot, true);
        const promptAuth = applyComfyUIAuth(snapshot.urls.prompt, auth);
        const uploaded: string[] = [];
        networkStarted = true;
        for (const ref of job.refs) {
          const response = await dependencies.http({ method: 'POST', ...applyComfyUIAuth(snapshot.urls.upload, auth), signal,
            body: { mode: 'multipart', fields: [{ name: 'type', value: 'input' }], files: [{ name: 'image', file: ref }] } });
          if (response.status < 200 || response.status >= 300) return { state: 'failed', error: channelError('ComfyUI 参考图上传失败。', response.status) };
          uploaded.push(uploadedImageName(response.body));
        }
        const workflow = patchWorkflow(snapshot, job, uploaded);
        stop(job.jobId);
        await connect(job, snapshot, auth, undefined, signal);
        signal?.addEventListener('abort', () => stop(job.jobId), { once: true });
        signal?.throwIfAborted();
        promptSent = true;
        const response = await dependencies.http({ method: 'POST', ...promptAuth, signal,
          body: { mode: 'json', json: { prompt: workflow, client_id: job.jobId, ...(comfyOrgKey ? { extra_data: { api_key_comfy_org: comfyOrgKey } } : {}) } } });
        const payload = asRecord(response.body);
        const taskId = nonemptyString(payload?.prompt_id);
        if (response.status >= 200 && response.status < 300 && taskId) {
          const session = sessions.get(job.jobId);
          if (session) session.taskId = taskId;
          return { state: 'submitted', taskId };
        }
        stop(job.jobId);
        const error = channelError(nonemptyString(asRecord(payload?.error)?.message) || nonemptyString(payload?.error) || 'ComfyUI 提交未返回有效任务 ID。', response.status);
        const failed = response.status >= 400 && response.status < 500 || response.status < 500 && Boolean(payload?.error);
        if (!failed) error.retryable = false;
        return { state: failed ? 'failed' : 'unknown', error };
      } catch (cause) {
        stop(job.jobId);
        const error = channelError(cause instanceof Error ? cause.message : 'ComfyUI 请求失败。');
        if (!networkStarted) { error.category = 'validation'; error.retryable = false; }
        if (promptSent) error.retryable = false;
        return { state: promptSent ? 'unknown' : 'failed', error };
      }
    },
    async poll(job, taskId, signal, forceHistory = false): Promise<PollResult> {
      try {
        signal?.throwIfAborted();
        const snapshot = readSnapshot(job);
        const { auth } = await credentials(job, snapshot);
        await connect(job, snapshot, auth, taskId, signal);
        signal?.throwIfAborted();
        const session = sessions.get(job.jobId);
        const progress = session?.progress;
        if (progress?.error && (!progress.promptId || progress.promptId === taskId)) {
          stop(job.jobId);
          return { state: 'failed', error: { category: 'upstream', message: progress.error, retryable: false } };
        }
        if (!forceHistory && progress && progress.type !== 'status' && session?.updatedAt && Date.now() - session.updatedAt < 15_000 && !progress.completed && progress.type !== 'executed') {
          return { state: 'pending', ...(progress.progress === undefined ? {} : { progress: progress.progress }), ...(progress.currentNode ? { message: `正在执行节点 ${progress.currentNode}` } : {}) };
        }
        const response = await dependencies.http({ method: 'GET', ...applyComfyUIAuth(comfyUIHistoryUrl(snapshot.urls, taskId), auth), signal });
        if (response.status < 200 || response.status >= 300) return { state: 'failed', error: channelError('ComfyUI 查询任务失败。', response.status) };
        const root = asRecord(response.body);
        const entry = asRecord(root?.[taskId]) ?? (root?.outputs ? root : null);
        if (!entry) return { state: 'pending' };
        const failure = historyError(entry);
        if (failure) {
          stop(job.jobId);
          return { state: 'failed', error: { category: 'upstream', message: failure, retryable: false } };
        }
        const outputs: Output[] = [];
        const nodes = asRecord(entry.outputs) ?? {};
        const selection = snapshot.bindings.output;
        const nodeIds = snapshot.outputNodeIds?.length ? snapshot.outputNodeIds : selection ? [selection.nodeId] : Object.keys(nodes);
        const seen = new Set<string>();
        for (const nodeId of nodeIds) {
          for (const files of Object.values(asRecord(nodes[nodeId]) ?? {})) {
            if (!Array.isArray(files)) continue;
            for (const raw of files) {
              const file = outputFile(raw, snapshot.mediaKind);
              if (!file) continue;
              let url = comfyUIViewUrl(snapshot.urls, { ...file });
              const sameOrigin = new URL(url).origin === new URL(snapshot.urls.prompt).origin;
              const authorized = sameOrigin ? applyComfyUIAuth(url, auth) : { url, headers: {} };
              url = authorized.url;
              if (seen.has(url)) continue;
              seen.add(url);
              outputs.push({ kind: snapshot.mediaKind, source: { type: 'url', url, ...(Object.keys(authorized.headers).length ? { headers: authorized.headers } : {}) } });
            }
          }
        }
        if (outputs.length) { stop(job.jobId); return { state: 'done', outputs }; }
        const status = asRecord(entry.status);
        if (status?.completed === true || status?.status_str === 'success') {
          stop(job.jobId);
          return { state: 'failed', error: { category: 'upstream', message: 'ComfyUI 已完成，但所选输出节点暂未返回可用文件；保留原任务，可稍后取回。', retryable: true } };
        }
        return { state: 'pending' };
      } catch (cause) {
        return { state: 'failed', error: channelError(cause instanceof Error ? cause.message : 'ComfyUI 查询失败。') };
      }
    },
    preview(job) {
      const snapshot = readSnapshot(job);
      const auth: ComfyUIAuth = snapshot.auth.mode === 'none' ? { mode: 'none' } : snapshot.auth.mode === 'bearer' ? { mode: 'bearer', value: '***' }
        : { mode: snapshot.auth.mode, name: 'name' in snapshot.auth ? snapshot.auth.name : '', value: '***' };
      const authorized = applyComfyUIAuth(snapshot.urls.prompt, auth);
      return { method: 'POST', ...authorized, body: { mode: 'json', json: { prompt: patchWorkflow(snapshot, job, job.refs.map((ref) => ref.path.split(/[\\/]/).pop() ?? 'reference.png')) as JsonValue,
        client_id: job.jobId, ...(snapshot.comfyOrgKeyRequired ? { extra_data: { api_key_comfy_org: '***' } } : {}) } } };
    },
  };
}
