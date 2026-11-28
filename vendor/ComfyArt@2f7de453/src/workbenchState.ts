export interface AgentRuntime {
  id: string; label: string; kind: string; available: boolean; installed?: boolean
  chat_supported?: boolean; version?: string; detail?: string
}
export interface WorkspaceEntry { name?: string; path: string; exists: boolean; chosen: boolean }
export interface WorkbenchState {
  project: string; agents: AgentRuntime[]; agent_ready: boolean; default_agent: string
  backend: { url: string; reachable: boolean; version?: string; detail?: string }
  workspace: WorkspaceEntry
}
export interface WorkspaceChoice { project: string; name: string; path: string; create: boolean }
export interface WorkspaceResult extends Partial<WorkspaceEntry> { saved?: boolean; created?: boolean; needs_confirmation?: boolean }
export type WorkbenchRequest = (path: string, init?: RequestInit) => Promise<Response>

/** Shared request seam: caller provides the app's authenticated /api transport. */
export function createWorkbenchClient(request: WorkbenchRequest) {
  async function json<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await request(path, { cache: 'no-store', ...init })
    const body = await response.json().catch(() => { throw new Error('工作台返回了无效响应，请重新检测。') })
    if (!response.ok || body?.error) throw new Error(typeof body?.error === 'string' ? body.error : '工作台连接失败（' + response.status + '），请检查服务后重试。')
    return body as T
  }
  return {
    async read(project: string, signal?: AbortSignal): Promise<WorkbenchState> {
      const state = await json<WorkbenchState>('/comfyart/workbench/state?project=' + encodeURIComponent(project), { signal })
      if (state.project !== project || !Array.isArray(state.agents) || !state.workspace || !state.backend) throw new Error('工作台状态与当前项目不匹配，请重新检测。')
      return state
    },
    async save(choice: WorkspaceChoice, signal?: AbortSignal): Promise<WorkspaceResult> {
      if (!choice.project || !choice.name.trim() || !choice.path.trim()) throw new Error('请填写工作区名称和绝对目录。')
      return json<WorkspaceResult>('/comfyart/workbench/workspace', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ ...choice, name: choice.name.trim(), path: choice.path.trim() }),
      })
    },
  }
}

export function runtimeLabel(agent: AgentRuntime): string {
  if (agent.chat_supported === false) return agent.installed ? '已安装，待适配' : '未检测到安装'
  return agent.available ? '已连接' : '未连接'
}
